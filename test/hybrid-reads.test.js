import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fusedWorker } from "../examples/fused/http.js";
import { execFileSync } from "node:child_process";
import { bodyWorker } from "../bench/staging/bodies.js";
import { variants, selectedVariants } from "../bench/staging/variants.js";
import { gate } from "../bench/staging/gate.js";
import { measure } from "../bench/staging/client.js";
import { selectInputs } from "../bench/staging/stats.js";
import { transferReader } from "./transfer-reader.js";

const module = new WebAssembly.Module(readFileSync("build/fused-hybrid.wasm"));
const fixtures = selectInputs(["--runtime"]);
const maxBytes = 65536;

function post(path, body, length = body.length, headers = {}) {
  const request = new Request("https://example.org" + path, { method: "POST", body, headers });
  if (length !== null) request.headers.set("Content-Length", String(length));
  return request;
}

test("hybrid reads keep all three route contracts across kernel windows", async () => {
  const buffered = [];
  const limits = new WeakMap();
  const app = fusedWorker(module, { windowsPerRead: 4, hybrid: {
    maxBytes, boundFor: req => limits.get(req), onBuffered: req => buffered.push(req),
  } });
  const stream = fusedWorker(module, { windowsPerRead: 4 });
  for (const { path, body, expected } of fixtures) {
    const req = post(path, body);
    limits.set(req, body.length);
    const result = await app.fetch(req);
    assert.equal(result.status, 200);
    assert.equal(await result.text(), expected);
    assert.equal(buffered.includes(req), body.length <= maxBytes);
  }
  for (const [path, body, status] of [
    ["/words", "x".repeat(maxBytes), 200],
    ["/words", "x".repeat(maxBytes + 1), 200],
    ["/rgba", Buffer.alloc(maxBytes, 255), 200],
    ["/rgba", Buffer.alloc(32729), 400],
    ["/http/latency", fixtures[0].body.repeat(4), 200],
    ["/http/latency", "{}\n".repeat(10000) + " ".repeat(32457), 413],
    ["/http/latency", " ".repeat(32456) + "\n{}\n", 200],
  ]) {
    const req = post(path, body);
    limits.set(req, body.length);
    const a = await app.fetch(req);
    const b = await stream.fetch(post(path, body));
    assert.equal(a.status, status);
    assert.equal(a.status, b.status);
    assert.equal(await a.text(), await b.text());
    assert.equal(buffered.includes(req), body.length <= maxBytes);
  }
});

test("a size hint alone never selects arrayBuffer and inaccurate hints do not truncate uploads", async () => {
  const limits = new WeakMap();
  const app = fusedWorker(module, { windowsPerRead: "adaptive", hybrid: {
    maxBytes, boundFor: req => limits.get(req),
    onBuffered: () => assert.fail("Unexpected buffer allocation"),
  } });
  for (const [length, limit, headers] of [
    [null, 42], ["", 42], [0, 42], ["+2", 42], ["1e1", 42], ["2.5", 42], [1, undefined],
    [3, 2], [1, maxBytes + 1], [2, NaN], [1, 42, { "Content-Encoding": "gzip" }],
    [1, 42, { "Transfer-Encoding": "chunked" }], [maxBytes + 1, maxBytes],
  ]) {
    const req = post("/words", "", length, headers);
    const body = transferReader(Buffer.alloc(100000, 65));
    Object.defineProperty(req, "body", { value: body });
    limits.set(req, limit);
    const response = await app.fetch(req);
    assert.deepEqual(await response.json(), { lines: 0, words: 1, bytes: 100000 });
    assert.equal(body.released, true);
  }
  const empty = await app.fetch(post("/words", null, null));
  assert.deepEqual(await empty.json(), { lines: 0, words: 0, bytes: 0 });
});

test("bounded reads check actual bytes and release the shared slot on every exit", async () => {
  const buffered = [];
  const app = fusedWorker(module, { hybrid: {
    maxBytes, maxConcurrent: 1, boundFor: () => maxBytes, onBuffered: req => buffered.push(req),
  } });
  const wait = Promise.withResolvers();
  const first = post("/words", "one");
  first.arrayBuffer = () => wait.promise;
  const pending = app.fetch(first);
  const second = await app.fetch(post("/rgba", Buffer.alloc(4, 255)));
  assert.deepEqual(await second.json(), { pixels: 1, opaque: 1, luma: 255 });
  assert.deepEqual(buffered, [first]);
  wait.resolve(new TextEncoder().encode("one").buffer);
  assert.equal((await (await pending).json()).words, 1);
  for (const path of ["/words", "/rgba", "/http/latency"]) {
    const req = post(path, Buffer.alloc(maxBytes + 1), 10);
    assert.equal((await app.fetch(req)).status, 413);
    assert.equal(buffered.at(-1), req);
  }
  const failure = post("/words", "failed");
  failure.arrayBuffer = async () => { throw new Error("interrupted"); };
  app.onError(() => new Response(null, { status: 500 }));
  assert.equal((await app.fetch(failure)).status, 500);
  const last = post("/words", "one two", 1);
  assert.equal((await (await app.fetch(last)).json()).words, 2);
  assert.equal(buffered.at(-1), last);
});

test("hybrid reads require a finite bound and a positive concurrency budget", () => {
  for (const hybrid of [{}, { maxBytes }, { maxBytes, boundFor: () => 1, maxConcurrent: 0 },
    { maxBytes: 0, boundFor: () => 1 }, { maxBytes: Infinity, boundFor: () => 1 }]) {
    assert.throws(() => fusedWorker(module, { hybrid }), /buffering policy/);
  }
});

test("body staging verifies the reader for every size and route", async t => {
  const endpoints = { stream: "https://stream", buffered: "https://buffered" };
  const apps = { stream: gate(bodyWorker(module, false)), buffered: gate(bodyWorker(module, true)) };
  const fixtures = selectInputs(["--bodies"]);
  assert.deepEqual(variants(endpoints), selectedVariants(["--bodies"]));
  assert.throws(() => variants({ buffered: "" }), /complete/);
  assert.equal(new Set(fixtures.map(f => Buffer.byteLength(f.expected))).size, 9);
  let omit = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const req = new Request(url, init);
    req.headers.set("Content-Length", Buffer.byteLength(init.body));
    const response = await apps[url.hostname].fetch(req, { STAGE_KEY: "test" });
    if (omit) response.headers.delete("X-Stage-Read");
    return response;
  });
  const run = await measure(endpoints, "test", { fixtures, clients: 1 });
  assert.equal(run.rounds, 4);
  assert.equal(run.samples.length, 92);
  assert.equal(run.samples.filter(s => s.read === "buffer").length, 31);
  assert.ok(run.samples.every(s => s.ok));
  for (const sample of run.samples) Object.assign(sample, { outcome: "ok", cpu: 1, wall: 2 });
  const report = () => execFileSync(process.execPath, ["bench/staging/report.js", "--bodies", "-"], {
    input: JSON.stringify(run), encoding: "utf8", stdio: "pipe",
  });
  assert.match(report(), /all 1 MiB mean CPU ms 1.000 1.000/);
  run.samples.at(-1).read = "buffer";
  assert.throws(report, /Unexpected body reader/);
  omit = true;
  await assert.rejects(measure(endpoints, "test", { fixtures }), /returned 200/);
});

test("a nested request from the bound callback also shares the read limit", async () => {
  const buffered = [];
  const outer = post("/words", "one two");
  const inner = post("/rgba", Buffer.alloc(4));
  let nested;
  const app = fusedWorker(module, { hybrid: {
    maxBytes, maxConcurrent: 1, onBuffered: req => buffered.push(req),
    boundFor(request) {
      if (request === outer) nested = app.fetch(inner);
      return maxBytes;
    },
  } });
  assert.equal((await (await app.fetch(outer)).json()).words, 2);
  assert.equal((await (await nested).json()).pixels, 1);
  assert.deepEqual(buffered, [inner]);
});
