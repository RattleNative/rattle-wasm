// Hold record count and window boundaries constant to isolate decoder CPU.
// Rotate through all six orders and keep all encoding and copying outside it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { wireInputs, wireRows } from "./wire-inputs.js";

const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync("build/groups-lookahead.wasm"))).exports;
const base = api.__input_base.value;
const descriptor = new Uint32Array(api.memory.buffer, base + 544, 4);
const result = new BigUint64Array(api.memory.buffer, base, 65);
const input = new Uint8Array(api.memory.buffer, base + 576, 32192);
const records = 4000;
const iterations = 1024;
const warmup = 6;
const rounds = 24;
const names = ["binary", "compact", "lookahead"];
const orders = [[0, 1, 2], [0, 2, 1], [1, 2, 0], [2, 1, 0], [2, 0, 1], [1, 0, 2]];
const cases = [];
for (const long of [false, true]) {
  const rows = wireRows(long).slice(0, records);
  const fixtures = wireInputs(rows, 2, 2);
  const expected = JSON.parse(fixtures[0].expected);
  const answer = [records, ...expected.groups.flatMap(g => [g.count, g.sum, g.min, g.max])].map(BigInt);
  const samples = [];
  for (let round = 0; round < warmup + rounds; round++) {
    const sample = [];
    for (const i of orders[round % orders.length]) {
      const { body } = fixtures[i === 0 ? 0 : 1];
      const aggregate = api["akashi::" + names[i] + "::aggregate"];
      input.set(body);
      descriptor.set([input.byteOffset, 0, body.length, 0]);
      const before = process.threadCpuUsage();
      for (let j = 0; j < iterations; j++) aggregate(base, base + 544);
      const { user, system } = process.threadCpuUsage(before);
      sample[i] = (user + system) * 1000 / (records * iterations);
      assert.deepEqual([...result], answer);
      assert.ok(body.equals(input.subarray(0, body.length)));
    }
    if (round >= warmup) samples.push(sample);
  }
  cases.push({ long, extensions: rows.filter(r => r.duration_ms >= 16384).length, samples });
}
console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, records, iterations, warmup, rounds, names, cases }));
