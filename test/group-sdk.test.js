import { gzipSync } from "node:zlib";
import { createTestHarness } from "wrangler";
import { groupWindow } from "../examples/groups/http.js";
import { transportWorker } from "../examples/groups/transport.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { producers } from "../build/group-sdk/reports.js";
import { encodeRows, wireRows } from "../bench/groups/wire-inputs.js";

const module = new WebAssembly.Module(readFileSync("build/group-sdk/reports.wasm"));
const { latency, quality } = producers;

function reducer(name) {
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base.value;
  const memory = api.memory.buffer;
  const prefix = "akashi::" + name + "::";
  const result = new BigUint64Array(memory, base, 65);
  api[prefix + "ranges"](base);
  const n = Number(result[0]);
  return (bytes, compact = true) => {
    const input = new Uint8Array(memory, base + 576, bytes.length);
    input.set(bytes);
    new Uint32Array(memory, base + 544, 4).set([input.byteOffset, 0, bytes.length, 0]);
    api[prefix + (compact ? "aggregate_compact" : "aggregate")](base, base + 544);
    assert.deepEqual(input, new Uint8Array(bytes));
    return [...result.slice(0, 1 + 4 * n)];
  };
}

test("generated producers match the little-endian wire contract and support offset destinations", () => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.equal(new WebAssembly.Instance(module).exports.memory.buffer.byteLength, 65536);
  const rows = [0, 16383, 16384, 4294967295].map(duration_ms => ({ cached: false, status: 200, duration_ms }));
  assert.equal(Buffer.from(latency.encode(rows)).toString("hex"),
    "c8000000c800fe7fc800008001000000c800feffffff0300");
  assert.deepEqual([...quality.encode([{ ready: true, grade: 65535, size: 0 }])], [255, 255, 1, 0]);
  assert.equal(latency.encode([]).length, 0);
  const target = new Uint8Array(35).fill(123);
  const bytes = latency.encodeInto(rows, target.subarray(3));
  assert.equal(bytes.buffer, target.buffer);
  assert.deepEqual(bytes, latency.encode(rows));
  assert.ok(target.slice(0, 3).every(n => n === 123));
  assert.ok(target.slice(3 + bytes.length).every(n => n === 123));
  assert.throws(() => latency.encodeInto(rows, new Uint8Array(31)), RangeError);
  for (const long of [false, true]) {
    const data = wireRows(long);
    assert.ok(encodeRows(data, "compact").equals(latency.encode(data)));
  }
});

test("the producer rejects missing, non-integer and out-of-domain fields", () => {
  const row = { ready: true, grade: 17, size: 25 };
  for (const value of [undefined, 0, "true"]) {
    assert.throws(() => quality.encode([{ ...row, ready: value }]), TypeError);
  }
  for (const field of ["grade", "size"]) {
    for (const value of [-1, null, undefined, 0.5, Infinity, NaN, "2", field === "grade" ? 65536 : 2 ** 32]) {
      assert.throws(() => quality.encode([row, { ...row, [field]: value }]), RangeError);
    }
  }
});

test("both decoders match independent totals for arbitrary input order and both Boolean polarities", () => {
  for (const name of Object.keys(producers)) {
    const reduce = reducer(name);
    const ok = name === "quality";
    const groups = ok ? 4 : 16;
    const rows = [];
    const accepted = [];
    for (const flag of [true, false]) {
      for (const code of [0, 16, 17, 199, 200, 299, 300, 315, 316, 65535]) {
        for (const n of [0, 9, 10, 24, 25, 99, 100, 159, 160, 16383, 16384, 4294967295]) {
          rows.push(ok ? { size: n, ready: flag, grade: code } : { status: code, duration_ms: n, cached: flag });
          if (ok ? flag && code >= 17 && code <= 315 : !flag && code >= 200 && code <= 299) accepted.push(n);
        }
      }
    }
    const expected = [rows.length];
    for (let i = 1; i <= groups; i++) {
      const values = accepted.filter(v => v < i * (ok ? 25 : 10));
      expected.push(values.length, values.reduce((a, b) => a + b, 0), Math.min(...values), Math.max(...values));
    }
    const text = Buffer.from(rows.map(r => JSON.stringify(r)).join("\n"));
    assert.deepEqual(reduce(text, false), expected.map(BigInt));
    assert.deepEqual(reduce(producers[name].encode(rows)), expected.map(BigInt));
    for (const hex of ["01", "0102", "010203", "00000080", "0000008000000000", "0000008000000400"]) {
      const bad = reduce(Buffer.from("c8000000" + hex, "hex"));
      assert.equal(bad[0], 2n ** 64n - 1n);
      assert.ok(bad.slice(1).every(n => n === 0n));
    }
    assert.ok(reduce(new Uint8Array()).every(n => n === 0n));
  }
});

test("a custom gzip expansion limit includes the last partial row and accepts an exact fit", async () => {
  const body = Buffer.from('{"ready":true,"grade":30,"size":7}');
  for (const maxExpandedBytes of [0, -1, 1.5, Infinity]) {
    assert.throws(() => transportWorker(module, ["quality"], { maxExpandedBytes }), RangeError);
  }
  for (const maxExpandedBytes of [body.length - 1, body.length]) {
    const app = transportWorker(module, ["quality"], { maxExpandedBytes });
    const result = await app.request("/quality", {
      method: "POST", headers: { "Content-Type": "application/gzip" }, body: gzipSync(body),
    });
    assert.equal(result.status, maxExpandedBytes === body.length ? 200 : 413);
  }
});

function bodies(producer, rows) {
  const text = Buffer.from(rows.map(r => JSON.stringify(r)).join("\n"));
  return [["application/x-ndjson; charset=utf-8", text], ["application/gzip", gzipSync(text)],
    [producer.contentType, producer.encode(rows)]];
}

test("the opt-in routes share one report across fragmented JSONL, gzip and compact uploads", async () => {
  const app = transportWorker(module, ["latency", "quality"]);
  assert.throws(() => transportWorker(module, ["missing"]), /Missing compact/);
  const send = (producer, type, body, encoding = "identity") => app.request(producer.path, {
    method: "POST", body, duplex: "half", headers: { "Content-Type": type, "Content-Encoding": encoding },
  });
  for (const type of ["", "application/json", latency.contentType, "application/vnd.rattle.compact.v2; schema=quality"]) {
    assert.equal((await send(quality, type, new Uint8Array())).status, 415);
  }
  assert.equal((await send(quality, "application/x-ndjson", "{}", "gzip")).status, 415);
  const rows = Array.from({ length: groupWindow / 4 - 1 }, () => ({ grade: 17, ready: true, size: 24 }));
  rows.push({ grade: 17, ready: true, size: 16384 }, { grade: 315, ready: true, size: 25 });
  const requests = bodies(quality, rows).map(([type, body]) => {
    let offset = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (offset >= body.length) return controller.close();
        const end = offset + (offset < 10 ? 1 : 4013);
        controller.enqueue(body.subarray(offset, end));
        offset = end;
      },
    });
    return send(quality, type, stream);
  });
  const responses = await Promise.all(requests);
  for (const r of responses) assert.equal(r.status, 200);
  const reports = await Promise.all(responses.map(r => r.json()));
  assert.deepEqual(reports[1], reports[0]);
  assert.deepEqual(reports[2], reports[0]);
  assert.equal(reports[0].records, rows.length);
  assert.equal(reports[0].groups[0].count, rows.length - 2);
  assert.equal(reports[0].groups[1].max, 25);
  const invalid = new Uint8Array(groupWindow + 8);
  invalid[groupWindow + 3] = 128;
  assert.equal((await send(quality, quality.contentType, invalid)).status, 400);
  assert.equal((await send(quality, quality.contentType, invalid.subarray(1))).status, 400);
  assert.equal((await send(quality, "application/gzip", new Uint8Array([1]))).status, 400);
  assert.equal((await send(quality, "application/gzip", gzipSync(Buffer.alloc(1048577, 10)))).status, 413);
  assert.equal((await send(quality, "application/x-ndjson", " ".repeat(groupWindow))).status, 413);
  const empty = await send(quality, quality.contentType, quality.encode([]));
  assert.equal((await empty.json()).records, 0);
});

test("workerd handles overlapping encodings on both generated routes", async t => {
  const server = createTestHarness({ workers: [{ configPath: "./examples/groups/wrangler.sdk.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const sources = [[latency, wireRows(true)], [quality, [{ ready: true, size: 7, grade: 199 }]]];
  await Promise.all(sources.map(async ([producer, rows]) => {
    const answers = await Promise.all(bodies(producer, rows).map(async ([type, body]) => {
      const response = await fetch(new URL(producer.path, url), {
        method: "POST", headers: { "Content-Type": type }, body,
      });
      assert.equal(response.status, 200);
      return response.text();
    }));
    assert.equal(new Set(answers).size, 1);
    assert.equal(JSON.parse(answers[0]).records, rows.length);
  }));
});
