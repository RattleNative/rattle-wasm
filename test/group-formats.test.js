import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { gzipSync, gunzipSync } from "node:zlib";
import { formatWorker } from "../bench/groups/formats.js";
import { schedule } from "../bench/groups/shared-inputs.js";
import { pairedTimes, validateFormats } from "../bench/groups/format-stats.js";
import { formatInputs, produce } from "../bench/groups/format-inputs.js";
import { gate } from "../bench/staging/gate.js";
import { groupWindow } from "../examples/groups/http.js";
import { measureFormats } from "../bench/staging/formats.js";
import { selectedVariants, variants } from "../bench/staging/variants.js";
import { transferReader } from "./transfer-reader.js";

const module = new WebAssembly.Module(readFileSync("build/groups-formats.wasm"));
const inputs = formatInputs();

function upload(path, headers, body) {
  const req = new Request("http://localhost" + path, { method: "POST", headers, body });
  if (headers["content-type"] !== "application/gzip") {
    Object.defineProperty(req, "body", { value: transferReader(body) });
  }
  return req;
}

test("all format cells carry equivalent records and distinct response sizes", () => {
  assert.deepEqual(selectedVariants(["--group-formats"]), ["formats"]);
  assert.deepEqual(variants({ formats: "local" }), ["formats"]);
  assert.throws(() => variants({ shared: "local", formats: "local" }));
  assert.equal(new Set(inputs.map(f => f.expected.length)).size, 32);
  assert.equal(new WebAssembly.Instance(module).exports.memory.buffer.byteLength, 65536);
  for (let i = 0; i < inputs.length; i += 4) {
    const group = inputs.slice(i, i + 4);
    const [js, text, gzip, compact] = group.map(produce);
    assert.ok(text.equals(js) && text.equals(gunzipSync(gzip)));
    assert.ok(compact.equals(produce(inputs[(i ^ 4) + 3])));
    assert.ok(group.every(f => f.expected.trimEnd() === group[0].expected.trimEnd()));
  }
});

test("invalid compression, excess expansion and malformed binary frames never leak partial totals", async () => {
  const app = formatWorker(module);
  const send = (i, bytes) => app.fetch(upload("/events?cell=" + inputs[i].label,
    { "content-type": inputs[i].type, "content-length": String(bytes.length) }, bytes));
  const compressed = produce(inputs[2]);
  const damaged = Buffer.from(compressed);
  damaged[damaged.length - 8] ^= 1;
  assert.equal((await send(2, damaged)).status, 400);
  assert.equal((await send(2, gzipSync(Buffer.alloc(1048577, 10)))).status, 413);
  assert.equal((await send(3, produce(inputs[3]).subarray(0, -1))).status, 400);
  assert.equal((await send(3, Buffer.from([0, 0, 0, 128]))).status, 400);
  for (const i of [1, 2, 3]) assert.equal(await (await send(i, produce(inputs[i]))).text(), inputs[i].expected);
});

test("dedicated producers include encoding time and reuse four sockets across 80 uploads", async t => {
  const app = gate(formatWorker(module));
  const sockets = new Set();
  const server = createServer(async (req, res) => {
    sockets.add(req.socket);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await app.fetch(upload(req.url, req.headers, Buffer.concat(chunks)), { STAGE_KEY: "local" });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const target = { formats: "http://127.0.0.1:" + server.address().port };
  const { samples } = await measureFormats(target, "local", { clients: 4, rounds: 1 });
  assert.equal(samples.length, 80);
  assert.equal(sockets.size, 4);
  for (const [index, s] of samples.entries()) {
    const f = inputs[s.cell];
    assert.equal(s.reused, index >= 4);
    assert.equal(s.bytes, f.bytes);
    assert.ok(s.encodedMs > 0 && s.encodedMs <= s.readyMs && s.readyMs <= s.ms && s.producerUs >= 0);
    assert.ok(s.ok && (f.arm !== "gzip" || s.spare === "sized"));
  }
});

test("format analysis pairs complete socket rotations and rejects inconsistent upload data", () => {
  const samples = schedule(8, 3).flatMap(({ round, cells }, i) => cells.map((cell, lane) => ({
    variant: "formats", index: i * 8 + lane, cell, lane, round, first: false, reused: true,
    bytes: inputs[cell].bytes, windows: Math.ceil(inputs[cell].decoded / groupWindow),
    spare: inputs[cell].arm === "gzip" ? "sized" : "hit", ok: true, outcome: "ok", status: 200,
    producerUs: 10, encodedMs: 1, readyMs: 2, sentMs: 3, headersMs: 4,
    ms: 100 + lane * 10 - cell, cpu: 1, wall: 1,
  })));
  const run = { samples, clients: 8, rounds: 3 };
  const bursts = validateFormats(run, inputs);
  assert.deepEqual(pairedTimes(bursts, 3, 1), { medianMs: -2, wins: 3, count: 3 });
  assert.throws(() => pairedTimes(bursts, 7, 1));
  for (const change of [{ bytes: 0 }, { producerUs: -1 }, { encodedMs: 3 }, { windows: 0 }, { spare: "unknown" }]) {
    assert.throws(() => validateFormats({ ...run, samples: samples.with(0, { ...samples[0], ...change }) }, inputs));
  }
});
