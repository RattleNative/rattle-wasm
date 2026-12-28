import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTestHarness } from "wrangler";
import { edgeFastNames, selectedVariants, variants } from "../bench/staging/variants.js";
import { edgeInputs, serialize } from "../bench/edge/inputs.js";
import { sharedEdgeWorker } from "../bench/edge/shared.js";
import { rotateKeys } from "../bench/groups/line-inputs.js";
import { producers } from "../build/edge/worker.js";
import { edgeWorker } from "../examples/edge/wasm.js";
import { fusedWorker } from "../examples/edge/fast/binding.js";

const load = name => new WebAssembly.Module(readFileSync("build/" + name + "/worker.wasm"));
const module = load("edge-fast");
const original = edgeWorker(load("edge"));
const vector = edgeWorker(module);
const fused = fusedWorker(module);
const post = (app, body, path = "/analytics", type = "application/x-ndjson") =>
  app.request(path, { method: "POST", body, headers: { "Content-Type": type }, duplex: "half" });

test("all four edge implementations receive identical JSON inputs", async () => {
  assert.deepEqual(selectedVariants(["--edge-fast"]), edgeFastNames);
  assert.deepEqual(variants(Object.fromEntries(edgeFastNames.map(n => [n, "local"]))), edgeFastNames);
  assert.throws(() => variants({ wasmfused: "local" }));
  const inputs = edgeInputs(true);
  assert.equal(new WebAssembly.Instance(module).exports.memory.buffer.byteLength, 65536);
  for (let i = 0; i < inputs.length; i += 4) {
    const rows = inputs.slice(i, i + 4);
    assert.deepEqual(rows.map(f => f.arm), edgeFastNames);
    const f = rows[0];
    const body = serialize(f.rows, f.name);
    assert.ok(rows.every(r => r.type === f.type && r.bytes === body.length && serialize(r.rows, r.name) === body));
    for (const app of [original, vector, fused]) {
      const res = await post(app, body, f.path, f.type);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), "application/json");
      assert.equal(await res.text(), f.expected.trimEnd());
    }
  }
});

test("a single origin rotates all four implementations across matching JSON bodies", async () => {
  assert.deepEqual(selectedVariants(["--edge-shared"]), ["edgepool"]);
  assert.deepEqual(variants({ edgepool: "local" }), ["edgepool"]);
  assert.throws(() => variants({ edgepool: "local", jsplain: "local" }));
  const app = sharedEdgeWorker(module);
  const inputs = edgeInputs(true, true);
  assert.equal(inputs[8].bytes, inputs[12].bytes);
  assert.equal(inputs[8].expected.trimEnd(), inputs[12].expected.trimEnd());
  assert.equal(new Set(inputs[12].rows.map(row => Object.keys(row).join())).size, 6);
  await Promise.all(inputs.map(async f => {
    const req = new Request("http://local" + f.path + "?cell=" + f.label, {
      method: "POST", body: serialize(f.rows, f.name), headers: { "Content-Type": f.type },
    });
    const res = await app.fetch(req);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), f.expected);
  }));
});

test("SIMD preserves the scalar result at every prefix byte and every unsigned width", async () => {
  const line = '{"hit":false,"region":3,"bytes":4294967295}\n';
  const rows = [];
  for (const hit of [true, false]) {
    for (const bytes of [0, 1, 10, 100, 1000, 10000, 100000, 1000000, 10000000, 100000000, 4294967295]) {
      rows.push({ hit, region: bytes % 8, bytes });
    }
  }
  const prefix = serialize(rows, "analytics");
  const cases = [prefix, prefix + '{"bytes":7, "region":0, "h\\u0069t":true}', prefix + line.trim(),
    prefix + line.replace("4294967295", "4294967296"), prefix + line.replace("4294967295", "00"),
    prefix + line.replace("4294967295", "1e3"), prefix + line.replace("3,", "8,")];
  for (const text of [line, line.replace("false", "true")]) {
    for (let i = 0; i < text.length; i++) cases.push(prefix + text.slice(0, i) + "!" + text.slice(i + 1) + line);
  }
  for (let i = 0; i < 6; i++) {
    const rotated = serialize(rows.map(row => rotateKeys(row, i)), "analytics");
    const last = JSON.stringify(rotateKeys(JSON.parse(line), i));
    cases.push(rotated, rotated + last, rotated + last.replace("4294967295", "4294967296") + "\n" + line);
    for (let pos = 0; pos < last.length; pos++) {
      cases.push(last.slice(0, pos) + "!" + last.slice(pos + 1) + "\n" + line);
    }
  }
  for (const malformed of [
    '{"bytes":4294967295,"bytes":4294967295,"hit":true}',
    '{"bytes":0,"region":0,"region":1}',
    '{"region":1,"hit":true,"hit":false}',
    '{"bytes":4294967295,"hit":false,"region":7',
  ]) {
    cases.push(malformed + "\n" + line, malformed.slice(0, 48).padEnd(48));
  }
  for (const body of cases) {
    const expected = await post(original, body);
    const payload = await expected.text();
    for (const app of [vector, fused]) {
      const res = await post(app, body);
      assert.equal(res.status, expected.status);
      assert.equal(await res.text(), payload);
    }
  }
});

test("fused calls isolate overlapping windows, exact boundaries and late errors", async () => {
  const p = producers.analytics;
  const row = { hit: true, region: 7, bytes: 4294967295 };
  const short = { hit: false, region: 1, bytes: 1 };
  const payload = p.encode([...Array(8047).fill(short), row, ...Array(8048).fill(row)]);
  const text = (JSON.stringify(row).padEnd(32191) + "\n").repeat(3);
  const request = (body, type) => post(fused, body, p.path, type);
  const compact = body => request(body, p.contentType);
  const responses = await Promise.all([compact(payload), request(text), compact(payload.slice(0, -4)), request(text + "{")]);
  assert.deepEqual(responses.map(r => r.status), [200, 200, 400, 400]);
  assert.equal((await responses[0].json()).regions[7].saved, 8049 * row.bytes);
  assert.equal((await responses[1].json()).regions[7].saved, 3 * row.bytes);
  assert.equal((await request("x".repeat(32192))).status, 413);
  assert.equal((await compact(new Uint8Array(1048580))).status, 413);
  assert.equal((await compact(new Uint8Array(1048576))).status, 200);
  assert.equal((await compact(payload.slice(0, -1))).status, 400);
  assert.equal((await request("")).status, 200);
  assert.equal((await request(text)).status, 200);
});

test("fused wire errors discard partial gateway and webhook projections", async () => {
  const gateway = producers.gateway;
  const tenant = "/gateway/27";
  const data = gateway.encode([{ priority: false, region: 2, units: 4 }]);
  assert.deepEqual(await (await post(fused, data, tenant, gateway.contentType)).json(), { tenant: 27, shard: 43, cost: 4 });
  for (const body of [data.slice(0, 0), Buffer.concat([data, data])]) {
    assert.equal((await post(fused, body, tenant, gateway.contentType)).status, 400);
  }
  const record = '{"paid":true,"currency":840,"cents":4294967295}'.padEnd(1023) + "\n";
  const webhook = n => post(fused, record.repeat(n), "/webhook");
  assert.equal((await webhook(65)).status, 400);
  assert.deepEqual((await (await webhook(64)).json()).net_cents, Array(64).fill(4209067949));
  assert.deepEqual(await (await webhook(0)).json(), { records: 0, net_cents: [] });
});

for (const config of ["vector", "fast"]) {
  test(`workerd serves both formats on the ${config} entry point`, async t => {
    const configPath = `./examples/edge/wrangler.${config}.jsonc`;
    const server = createTestHarness({ workers: [{ configPath }] });
    t.after(() => server.close());
    const { url } = await server.listen();
    await Promise.all(edgeInputs().filter(f => !f.warm && f.arm.startsWith("wasm")).map(async f => {
      const body = f.arm === "wasmpacked" ? producers[f.name].encode(f.rows) : serialize(f.rows, f.name);
      const res = await fetch(new URL(f.path, url), { method: "POST", body, headers: { "Content-Type": f.type } });
      assert.equal(res.status, 200);
      assert.equal(await res.text(), f.expected.trimEnd());
    }));
  });
}

test("batching reduces analytics calls while preserving the original row and upload limits", async () => {
  const counts = [[], []];
  const workers = counts.map((calls, i) => fusedWorker(module, {
    batch: Boolean(i), onCall: (size, last) => calls.push({ size, last }),
  }));
  const inputs = edgeInputs(true, true);
  for (const f of [inputs[8], inputs[12]]) {
    for (const [i, app] of workers.entries()) {
      const calls = counts[i];
      calls.length = 0;
      const res = await post(app, serialize(f.rows, f.name));
      assert.equal(await res.text(), f.expected.trimEnd());
      assert.equal(calls.length, i ? 5 : 20);
      assert.equal(calls.reduce((sum, c) => sum + c.size, 0), f.bytes);
      assert.deepEqual(calls.filter(c => c.last), [calls.at(-1)]);
    }
  }
  const wide = workers[1];
  const line = '{"bytes":7,"region":1,"hit":true}';
  const row = line.padEnd(32191) + "\n";
  const bad = line.padEnd(32192);
  for (const body of [bad, row + bad, row + bad + "\n" + row, row.repeat(5) + bad, bad.repeat(4)]) {
    for (const app of workers) assert.equal((await post(app, body)).status, 413);
  }
  const limit = (line.padEnd(255) + "\n").repeat(4096);
  assert.equal((await post(wide, limit + " ")).status, 413);
  const results = await Promise.all([limit, row.repeat(5), row + line, row.repeat(4)].map(async body =>
    (await (await post(wide, body)).json()).records));
  assert.deepEqual(results, [4096, 5, 2, 4]);
  for (const f of edgeInputs().filter(f => !f.warm && f.arm === "wasmpacked")) {
    const res = await post(wide, producers[f.name].encode(f.rows), f.path, f.type);
    assert.equal(await res.text(), f.expected.trimEnd());
  }
});
