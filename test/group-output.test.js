import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { accumulate, compactWorker, renderGroups, wasmRenderer } from "../examples/groups/compact.js";
import { groupWindow } from "../examples/groups/http.js";
import { groupInputs } from "../bench/groups/fixtures.js";
import { sizes } from "../bench/groups/limits.js";
import { transferReader } from "./transfer-reader.js";

const load = name => new WebAssembly.Module(readFileSync("build/groups-" + name + ".wasm"));
const output = load("output");
const apps = [load("combined"), output].map(module => compactWorker(module, sizes.map(n => "g" + n)));

test("JS and Wasm preserve all decimal digits up to 96 bits and return owned data", () => {
  const api = new WebAssembly.Instance(output).exports;
  assert.equal(api.memory.buffer.byteLength, 65536);
  const encode = wasmRenderer(api);
  const words = new Uint32Array(146);
  words.fill(0xffffffff);
  const max = 2n ** 64n - 1n;
  const sums = [0n, 9n, 10n, 4294967295n, 4294967296n, 2n ** 53n - 1n, 2n ** 53n,
    2n ** 53n + 1n, max, max + 1n, max + 2n, 10n ** 20n, 10n ** 28n, 2n ** 95n, 2n ** 96n - 2n, 2n ** 96n - 1n];
  const expected = sums.map((value, i) => {
    const at = i * 9 + 6;
    for (let j = 0; j < 3; j++) words[at + j] = Number((value >> BigInt(j * 32)) & 0xffffffffn);
    return `{"lo":4294967295,"hi":4294967295,"count":${max},"sum":${value},"min":4294967295,"max":4294967295}`;
  });
  const json = `{"records":${max},"groups":[${expected}]}`;
  assert.equal(renderGroups(words), json);
  const first = encode(words);
  words.fill(0);
  assert.equal(new TextDecoder().decode(encode(words)), renderGroups(words));
  assert.equal(new TextDecoder().decode(first), json);
});

test("record, count, and sum carries survive the next window", () => {
  const words = new Uint32Array([0xffffffff, 0, 0, 255, 0xffffffff, 0, 0xffffffff, 0xffffffff, 0, 4, 17]);
  const window = new Uint32Array([1, 0, 1, 0, 1, 0, 1, 0, 1, 0]);
  accumulate(words, window);
  assert.deepEqual([...words], [0, 1, 0, 255, 0, 1, 0, 0, 1, 1, 17]);
  accumulate(words, window);
  assert.deepEqual([...words], [1, 1, 0, 255, 1, 1, 1, 0, 1, 1, 17]);
});

test("overlapping reads and delayed consumers never share group results", async () => {
  const fixtures = [...groupInputs(16), ...groupInputs(256), ...groupInputs(1024)];
  for (const app of apps) {
    const replies = await Promise.all(fixtures.map(({ path, body }) => {
      const req = new Request("https://example.org" + path, { method: "POST" });
      Object.defineProperty(req, "body", { value: transferReader(Buffer.from(body)) });
      return app.fetch(req);
    }));
    for (const [i, response] of replies.entries()) {
      assert.equal(response.headers.get("content-type"), "application/json");
      assert.equal(await response.text(), fixtures[i].expected);
    }
  }
});

test("late rejection and failed reads release the accumulator without retaining totals", async () => {
  for (const app of apps) {
    const first = groupInputs(256).at(-1);
    const bad = await app.request(first.path, { method: "POST", body: first.body + " ".repeat(groupWindow) });
    assert.equal(bad.status, 413);
    const req = new Request("https://example.org" + first.path, { method: "POST" });
    const reader = transferReader(Buffer.from(first.body));
    const read = reader.readAtLeast.bind(reader);
    reader.readAtLeast = (...args) => {
      if (reader.reads.length) throw new Error("Interrupted upload");
      return read(...args);
    };
    Object.defineProperty(req, "body", { value: reader });
    app.onError(() => new Response(null, { status: 500 }));
    assert.equal((await app.fetch(req)).status, 500);
    assert.equal(reader.released, true);
    const next = await app.request(first.path, { method: "POST", body: "{}" });
    const result = await next.json();
    assert.equal(result.records, 1);
    assert.equal(result.groups.length, 16);
    assert.ok(result.groups.every(g => !g.count && !g.sum && g.min === null && g.max === null));
  }
});

test("standalone Wasm output matches the original Worker across concurrent requests", async t => {
  const { createTestHarness } = await import("wrangler");
  const { groupedWorker } = await import("../examples/groups/http.js");
  const baseline = groupedWorker(new WebAssembly.Module(readFileSync("build/grouped-latency.wasm")), ["latency"]);
  const server = createTestHarness({ workers: [{ configPath: "./examples/groups/wrangler.output.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const row = '{"status":200,"cached":false,"duration_ms":4294967295}\n';
  const bodies = [row, row.repeat(4000), groupInputs()[0].body, row + " ".repeat(groupWindow), "", "null\n"];
  const replies = await Promise.all(bodies.map(body =>
    fetch(new URL("/latency", url), { method: "POST", body })));
  for (const [i, body] of bodies.entries()) {
    const reference = await baseline.request("/latency", { method: "POST", body });
    assert.equal(replies[i].status, reference.status);
    assert.equal(await replies[i].text(), await reference.text());
  }
});

test("output trials balance variant order and rotate the first group count", async t => {
  const { selectedVariants, variants } = await import("../bench/staging/variants.js");
  const { selectInputs } = await import("../bench/staging/stats.js");
  const { measure } = await import("../bench/staging/client.js");
  const args = ["--group-output"];
  const names = selectedVariants(args);
  assert.deepEqual(names, ["hono", "combined", "packed", "output"]);
  const endpoints = Object.fromEntries(names.map(name => [name, "https://" + name]));
  assert.deepEqual(variants(endpoints), names);
  const fixtures = selectInputs(args);
  t.mock.method(globalThis, "fetch", async url => {
    const input = fixtures.find(f => f.path === url.pathname);
    return new Response(input.expected, { headers: { "X-Stage-First": "0" } });
  });
  const { samples, rounds } = await measure(endpoints, "local", { fixtures, clients: 1 });
  assert.equal(rounds, 4);
  assert.ok(samples.every(row => row.ok));
  const timed = samples.filter(row => row.phase === "timed");
  assert.equal(timed.length, 64);
  assert.equal(new Set(timed.map(r => r.variant + r.index)).size, 64);
  assert.equal(new Set([0, 16, 32, 48].map(i => timed[i].label)).size, 4);
  for (const { label } of fixtures) {
    const group = timed.filter(row => row.label === label);
    for (let i = 0; i < 4; i++) {
      assert.equal(new Set([0, 4, 8, 12].map(j => group[i + j].variant)).size, 4);
    }
  }
});

test("a group Worker lends one cleared BYOB buffer across routes and replaces lost transfers", async () => {
  const decisions = [];
  const app = compactWorker(output, sizes.map(n => "g" + n), {
    reuseReads: true,
    onTake(body, hit) { decisions.push(hit); },
  });
  const inputs = groupInputs(256);
  async function post(input, fail = false) {
    const req = new Request("https://example.org" + input.path, {
      method: "POST", headers: { "Content-Length": String(input.body.length) },
    });
    const reader = transferReader(Buffer.from(input.body));
    const read = reader.readAtLeast.bind(reader);
    reader.readAtLeast = (n, target) => {
      if (!reader.reads.length) assert.ok(target.every(x => x === 0));
      if (fail) {
        target.buffer.transfer();
        throw new Error("Lost transfer");
      }
      return read(n, target);
    };
    Object.defineProperty(req, "body", { value: reader });
    const res = await app.fetch(req);
    assert.equal(reader.released, true);
    if (fail) assert.equal(res.status, 500);
    else if (input.expected === null) assert.equal(res.status, 413);
    else assert.equal(await res.text(), input.expected);
  }
  app.onError(() => new Response(null, { status: 500 }));
  await post(inputs[0]);
  await post(groupInputs(16)[0]);
  await Promise.all(Array.from({ length: 8 }, (_, i) => post(inputs[i % 4])));
  assert.deepEqual(decisions.splice(0), [false, true, ...Array(7).fill(false)]);
  await post(inputs[1], true);
  await post(inputs[2]);
  await post({ ...inputs[3], body: inputs[3].body + " ".repeat(groupWindow), expected: null });
  await post(inputs[0]);
  await post(inputs[1]);
  assert.deepEqual(decisions, [true, false, true, false, true]);
});

test("group reuse staging requires a decision and rejects hits on a fresh instance", async t => {
  const { selectedVariants, variants } = await import("../bench/staging/variants.js");
  const { selectInputs } = await import("../bench/staging/stats.js");
  const { measure } = await import("../bench/staging/client.js");
  const args = ["--group-reuse"];
  const names = selectedVariants(args);
  const endpoints = Object.fromEntries(names.map(name => [name, "https://" + name]));
  assert.deepEqual(variants(endpoints), ["hono", "combined", "output", "reused"]);
  const fixtures = selectInputs(args);
  assert.equal(fixtures.length, 4);
  const headers = { "X-Stage-First": "1" };
  t.mock.method(globalThis, "fetch", async url => {
    const input = fixtures.find(f => f.path === url.pathname);
    return new Response(input.expected, { headers });
  });
  const run = () => measure(endpoints, "local", { fixtures, clients: 1, rounds: 1 });
  await assert.rejects(run(), /reused/);
  headers["X-Stage-Spare"] = "hit";
  await assert.rejects(run(), /reused/);
  headers["X-Stage-First"] = "0";
  const { samples } = await run();
  assert.ok(samples.every(s => s.ok && s.spare === (s.variant === "reused" ? "hit" : undefined)));
});

test("reuse reports weight group counts equally and require all four workloads", async () => {
  const { execFileSync } = await import("node:child_process");
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "group-reuse-"));
  const path = join(dir, "run.json");
  const variants = ["hono", "combined", "output", "reused"];
  const samples = [];
  const rows = [];
  for (const variant of variants) {
    for (const [index, { label, expected }] of groupInputs().entries()) {
      samples.push({ variant, label, phase: "timed", index, ms: 1, cpu: 1, wall: 1, ok: true,
        first: false, outcome: "ok", spare: variant === "reused" ? "hit" : undefined });
      rows.push({ variant, timestamp: "1970-01-01 00:00:01", status: "success", httpResponseStatus: 200,
        responseBodyBytes: Buffer.byteLength(expected), cpuTimeUs: 100 * (index + 1),
        sampleInterval: index + 1, startupCpuTimeUs: 0, memoryUsageBytes: 1048576 });
    }
  }
  const run = () => {
    writeFileSync(path, JSON.stringify({ samples, started: 1000, ended: 2000, clients: 1, rounds: 1 }));
    return execFileSync(process.execPath, ["bench/staging/report.js", "--group-reuse", path, "-"], {
      input: JSON.stringify(rows), encoding: "utf8", stdio: "pipe",
    });
  };
  try {
    const report = run();
    assert.match(report, /timed hits 4 of 4/);
    assert.match(report, /reused 1 clients, balanced CPU us 250.0 zero startup 250.0/);
    rows.pop();
    assert.throws(run, /Incomplete group CPU sample/);
    samples.at(-1).first = true;
    assert.throws(run, /Invalid buffer reuse measurement/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
