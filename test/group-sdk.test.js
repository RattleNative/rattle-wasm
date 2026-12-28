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
