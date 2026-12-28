import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTestHarness } from "wrangler";
import { producers } from "../build/edge/worker.js";
import { edgeWorker } from "../examples/edge/wasm.js";
import { jsWorker } from "../bench/edge/control.js";
import { edgeInputs, serialize } from "../bench/edge/inputs.js";
import { edgeNames, selectedVariants, variants } from "../bench/staging/variants.js";

const module = new WebAssembly.Module(readFileSync("build/edge/worker.wasm"));
const wasm = edgeWorker(module);
const js = jsWorker();
const send = (app, path, body, type = "application/x-ndjson") => app.request(path, {
  method: "POST", headers: { "Content-Type": type }, body, duplex: "half",
});

test("all staged workloads preserve the reference response and declared wire sizes", async () => {
  assert.equal(new WebAssembly.Instance(module).exports.memory.buffer.byteLength, 65536);
  assert.deepEqual(selectedVariants(["--edge"]), edgeNames);
  assert.deepEqual(variants(Object.fromEntries(edgeNames.map(name => [name, "local"]))), edgeNames);
  assert.throws(() => variants({ jsplain: "local" }));
  await Promise.all(edgeInputs().map(async f => {
    const app = f.arm.startsWith("js") ? js : wasm;
    const p = producers[f.name];
    const packed = f.arm.endsWith("packed");
    if (packed) assert.equal(f.type, p.contentType);
    const bytes = packed ? p.encode(f.rows) : Buffer.from(serialize(f.rows, f.name));
    assert.equal(bytes.length, f.bytes);
    const res = await send(app, f.path, bytes, f.type);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), f.expected.trimEnd());
  }));
});

test("the gateway validates path parameters, body cardinality, types and routing bounds", async () => {
  const path = "/gateway/16";
  const type = "application/json";
  const row = '{"priority":false,"region":7,"units":10000}';
  for (const app of [js, wasm]) {
    const result = await send(app, path, row, type);
    assert.deepEqual(await result.json(), { tenant: 16, shard: 112, cost: 10000 });
    for (const tenant of ["0", "01", "1000000", "abc"]) {
      assert.equal((await send(app, "/gateway/" + tenant, row, type)).status, 400);
    }
    assert.equal((await send(app, "/unknown", row, type)).status, 404);
    assert.equal((await send(app, path, row, producers.analytics.contentType)).status, 415);
    for (const body of ["", row + "\n" + row, row.replace("false", "1"), row.replace("7", "8"),
      row.replace("10000", "10001"), row.replace("10000", "0"), "{", "null"]) {
      assert.equal((await send(app, path, body, type)).status, 400);
    }
  }
});

test("webhook fallback accepts nested metadata and escaped keys and rejects invalid selected fields", async () => {
  const row = '{"cents":4294967295,"meta":{"id":1},"currenc\\u0079":840, "paid":true}';
  const valid = await send(wasm, "/webhook", row + "\r\n");
  assert.deepEqual(await valid.json(), { records: 1, net_cents: [4209067949] });
  for (const body of [row + "\n{", row.replace("true", "null"), row.replace("840", "65536"),
    row.replace("4294967295", "4294967296"), row.replace("4294967295", "5e1"),
    row.replace("true", 'false,"paid":true'), row.replace("cents", "amount"), row.replace("840", "0840")]) {
    assert.equal((await send(wasm, "/webhook", body)).status, 400);
  }
  const p = producers.webhook;
  const rows = Array(65).fill({ paid: false, currency: 840, cents: 1 });
  for (const app of [js, wasm]) {
    assert.equal((await send(app, p.path, p.encode(rows), p.contentType)).status, 400);
    assert.equal((await send(app, p.path, "x".repeat(32192))).status, 413);
  }
});

test("analytics preserves extended words across fragments and rejects late framing and size errors", async () => {
  const p = producers.analytics;
  const short = { hit: false, region: 1, bytes: 16383 };
  const wide = { hit: true, region: 1, bytes: 4294967295 };
  const rows = [...Array(8047).fill(short), wide, wide];
  const body = p.encode(rows);
  for (const app of [js, wasm]) {
    const post = bytes => send(app, p.path, bytes, p.contentType);
    const res = await post(new ReadableStream({
      start(controller) {
        for (let i = 0; i < body.length; i += 59) controller.enqueue(body.slice(i, i + 59));
        controller.close();
      },
    }));
    const result = await res.json();
    assert.deepEqual(result.regions[1], { region: 1, requests: 8049, hits: 2,
      bytes: short.bytes * 8047 + 2 * wide.bytes, saved: 2 * wide.bytes });
    for (const broken of [body.slice(0, -1), body.slice(0, -4), body.slice().fill(0, -4),
      body.slice().fill(255, -4), p.encode([{ ...wide, region: 8 }])]) {
      assert.equal((await post(broken)).status, 400);
    }
    assert.equal((await post(new Uint8Array(1048580))).status, 413);
    assert.equal((await post(body)).status, 200);
  }
});

test("independent JSON and compact producers agree across field orders and integer widths", async () => {
  const p = producers.analytics;
  const values = [0, 1, 99, 100, 16383, 16384, 65535, 65536, 2147483648, 4294967295];
  const rows = Array.from({ length: 2400 }, (_, i) => {
    const row = { hit: i % 3 !== 0, region: i % 8, bytes: values[i % values.length] };
    const keys = Object.keys(row);
    if (i % 2) keys.reverse();
    keys.push(...keys.splice(0, i % 3));
    return Object.fromEntries(keys.map(k => [k, row[k]]));
  });
  const text = serialize(rows, "analytics");
  const reference = await (await send(js, p.path, text)).json();
  assert.equal(reference.records, rows.length);
  for (const [body, type] of [[text], [p.encode(rows), p.contentType]]) {
    assert.deepEqual(await (await send(wasm, p.path, body, type)).json(), reference);
  }
  const line = '{"hit":false,"region":1,"bytes":4294967295}';
  for (let n = 1; n < line.length; n++) {
    assert.equal((await send(wasm, p.path, line.slice(0, n))).status, 400);
  }
});

test("workerd serves all three routes concurrently from one Wasm page", async t => {
  const server = createTestHarness({ workers: [{ configPath: "./examples/edge/wrangler.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  await Promise.all(edgeInputs().filter(f => !f.warm && f.arm.startsWith("wasm")).map(async f => {
    const body = f.arm === "wasmpacked" ? producers[f.name].encode(f.rows) : serialize(f.rows, f.name);
    const res = await fetch(new URL(f.path, url), {
      method: "POST", body, headers: { "Content-Type": f.type },
    });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), f.expected.trimEnd());
  }));
});
