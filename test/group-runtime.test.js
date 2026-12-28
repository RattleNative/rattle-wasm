import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pooledReader, runtimeJS, runtimeWasm } from "../bench/groups/runtime.js";
import { runtimeInputs } from "../bench/groups/runtime-inputs.js";
import { groupWindow, GroupReadSpare } from "../examples/groups/http.js";
import { transferReader } from "./transfer-reader.js";

const module = new WebAssembly.Module(readFileSync("build/groups-lookahead.wasm"));
const fixtures = runtimeInputs();
const capacity = 4 * groupWindow;

function request(input, reader = transferReader(input.body), hint = input.body.length) {
  const req = new Request("https://example.org" + input.path, {
    method: "POST", headers: { "Content-Length": String(hint) },
  });
  Object.defineProperty(req, "body", { value: reader });
  return req;
}

test("the four independent runtime routes return the same unpadded report", async () => {
  const workers = [runtimeJS(true), runtimeJS(false), runtimeWasm(module, false), runtimeWasm(module, true)];
  assert.equal(new Set(fixtures.map(f => f.expected.length)).size, 4);
  for (const [i, fixture] of fixtures.entries()) {
    const responses = await Promise.all(workers.map((worker, j) =>
      worker.fetch(request([fixture.json, fixture.js, fixture.wasm, fixture.wasm][j]))));
    for (const [j, response] of responses.entries()) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("X-Stage-Spare"), j === 2 ? "sized" : i ? "hit" : "miss");
      assert.equal(await response.text(), fixture.expected);
    }
  }
});

test("measure the actual Wasm copies, terminal compaction and transferred buffer capacities", async t => {
  const within = Uint8Array.prototype.copyWithin;
  const set = Uint8Array.prototype.set;
  let moved = 0;
  const writes = [];
  t.mock.method(Uint8Array.prototype, "copyWithin", function (to, start, end) {
    moved += end - start;
    return within.call(this, to, start, end);
  });
  t.mock.method(Uint8Array.prototype, "set", function (bytes, offset) {
    if (this.length === groupWindow && bytes instanceof Uint8Array) writes.push(bytes.length);
    return set.call(this, bytes, offset);
  });
  for (const pooled of [false, true]) {
    const worker = runtimeWasm(module, pooled);
    for (const input of [fixtures[0].wasm, fixtures[2].wasm]) {
      moved = 0;
      writes.length = 0;
      const req = request(input);
      const response = await worker.fetch(req);
      assert.equal(await response.text(), input.expected);
      assert.deepEqual(req.body.reads, [pooled ? capacity : input.body.length + 1]);
      assert.equal(writes.reduce((a, b) => a + b, 0), input.body.length);
      assert.equal(moved, pooled ? 0 : writes.at(-1));
      assert.ok(req.body.released);
      t.diagnostic(JSON.stringify({ pooled, label: input.label, writes, moved }));
    }
  }
});

test("overlap reserves one buffer, uses sized fallbacks and clears returned storage", async () => {
  const input = fixtures[0].wasm;
  const worker = runtimeWasm(module, true);
  const requests = Array.from({ length: 8 }, () => request(input));
  const responses = await Promise.all(requests.map(req => worker.fetch(req)));
  assert.deepEqual(responses.map(r => r.headers.get("X-Stage-Spare")), ["miss", ...Array(7).fill("sized")]);
  assert.deepEqual(requests.map(req => req.body.reads[0]), [capacity, ...Array(7).fill(input.body.length + 1)]);
  const next = request(fixtures[2].wasm);
  const read = next.body.readAtLeast.bind(next.body);
  next.body.readAtLeast = (length, target) => {
    assert.ok(target.every(n => n === 0));
    return read(length, target);
  };
  const last = await worker.fetch(next);
  assert.equal(last.headers.get("X-Stage-Spare"), "hit");
  assert.equal(await last.text(), fixtures[2].expected);
  for (const response of responses) assert.equal(await response.text(), input.expected);
});

test("failed transfers, reducer errors and short hints cannot strand the reservation", async () => {
  const read = pooledReader();
  const hits = [];
  const spare = new GroupReadSpare((_, hit) => hits.push(hit));
  const input = fixtures[0].wasm;
  const broken = transferReader(input.body);
  broken.readAtLeast = async (_, target) => {
    target.buffer.transfer();
    throw new Error("lost");
  };
  await assert.rejects(read(request(input, broken), () => {}, spare), /lost/);
  assert.ok(broken.released);
  await assert.rejects(read(request(input), () => { throw new Error("consumer"); }, spare), /consumer/);
  for (const hint of [1, 0, NaN, input.body.length, capacity * 2]) {
    const parts = [];
    await read(request(input, transferReader(input.body), hint), bytes => parts.push(Buffer.from(bytes)), spare);
    assert.deepEqual(Buffer.concat(parts), input.body);
  }
  assert.deepEqual(hits, [false, false, false, true]);
});

test("a malformed final frame cannot contaminate a later pooled response", async () => {
  const input = fixtures[2].wasm;
  const worker = runtimeWasm(module, true);
  for (const suffix of [[1], [200, 0, 0, 128]]) {
    const body = Buffer.concat([input.body, Buffer.from(suffix)]);
    const res = await worker.fetch(request({ ...input, body }));
    assert.equal(res.status, 400);
    assert.equal(await (await worker.fetch(request(input))).text(), input.expected);
  }
});

for (const variant of ["runtime", "histogram", "lines", "generated"]) {
  test(variant + " pairs the same records across four balanced Worker positions", async t => {
    await checkDriver(t, variant);
  });
}

async function checkDriver(t, variant) {
  const { once } = await import("node:events");
  const { createServer } = await import("node:http");
  const { measureUpload } = await import("../bench/staging/upload.js");
  const { selectInputs } = await import("../bench/staging/stats.js");
  const { selectedVariants, variants } = await import("../bench/staging/variants.js");
  const args = ["--group-" + variant];
  const targets = {};
  const inputs = selectInputs(args);
  let omit = false;
  for (const name of selectedVariants(args)) {
    const field = variant === "generated" || variant === "lines" || name === "jsrows" ? "json" : name === "jscompact" ? "js"
      : name === "histogram" ? "histogram" : "wasm";
    const server = createServer(async (req, res) => {
      const parts = [];
      for await (const part of req) parts.push(part);
      const body = Buffer.concat(parts);
      const matched = inputs.find(c => c[field].body.equals(body));
      assert.equal(new URL(req.url, "http://localhost").pathname, matched[field].path);
      res.setHeader("X-Stage-First", "0");
      if (!omit) res.setHeader("X-Stage-Spare", "sized");
      res.end(matched.expected);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    targets[name] = "http://127.0.0.1:" + server.address().port;
  }
  assert.deepEqual(variants(targets), variant === "generated"
    ? ["jsrows", "ordered", "simdrows", "generated"] : variant === "lines"
    ? ["jsrows", "ordered", "simdrows", "rasonrows"] : variant === "histogram"
    ? ["jsrows", "jscompact", "wasmpool", "histogram"] : ["jsrows", "jscompact", "wasmbase", "wasmpool"]);
  const options = { fixtures: inputs, clients: 2 };
  const { samples } = await measureUpload(targets, "test", options);
  assert.equal(samples.length, 80);
  assert.ok(samples.every(s => s.ok && s.spare === "sized" && s.label.endsWith("-warm") === (s.phase === "warmup")));
  for (const variant of variants(targets)) {
    for (const label of ["normal", "long"]) {
      const group = samples.filter(s => s.variant === variant && s.label === label && !s.lane);
      assert.deepEqual(group.map(s => s.position).sort(), [0, 1, 2, 3]);
    }
  }
  omit = true;
  await assert.rejects(measureUpload(targets, "test", options), /Unexpected response/);
}
