// Pair resident input and a fresh copy into the same Wasm window. All
// methods use the same byte sequence, descriptor, and result layout.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groupWindow } from "../../examples/groups/http.js";
import { wireInputs, wireRows } from "./wire-inputs.js";

const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync("build/groups-histogram.wasm"))).exports;
const base = api.__input_base.value;
const descriptor = new Uint32Array(api.memory.buffer, base + 544, 4);
const result = new BigUint64Array(api.memory.buffer, base, 65);
const input = new Uint8Array(api.memory.buffer, base + 576, groupWindow);
const lookahead = api["akashi::lookahead::aggregate"];
const histogram = api["akashi::histogram::aggregate"];
const names = ["lookahead", "histogram", "lookaheadCopy", "histogramCopy"];
const warmup = 4;
const rounds = 16;
const cases = [];

function compare(label, rows) {
  const records = rows.length;
  const [{ body, expected }] = wireInputs(rows, 3, 1);
  const answer = [records, ...JSON.parse(expected).groups.flatMap(g =>
    [g.count, g.sum, g.min ?? 0, g.max ?? 0])].map(BigInt);
  const iterations = Math.ceil(8000000 / Math.max(records, 128));
  const methods = [
    () => lookahead(base, base + 544),
    () => histogram(base, base + 544),
    () => { input.set(body); lookahead(base, base + 544); },
    () => { input.set(body); histogram(base, base + 544); },
  ];
  const samples = [];
  for (let round = 0; round < warmup + rounds; round++) {
    const sample = [];
    for (const pos of [0, 1, 3, 2]) {
      const index = (round + pos) % 4;
      const run = methods[index];
      result.fill(0xffffffffffffffffn);
      descriptor.set([input.byteOffset, 0, body.length, 0]);
      if (index < 2) input.set(body);
      else input.fill(0);
      const before = process.threadCpuUsage();
      for (let i = 0; i < iterations; i++) run();
      const { user, system } = process.threadCpuUsage(before);
      sample[index] = user + system;
      assert.deepEqual([...result], answer);
      assert.ok(body.equals(input.subarray(0, body.length)));
    }
    if (round >= warmup) samples.push(sample);
  }
  // Subtracting two noisy timings can hide a small copy. Also measure
  // repeated writes directly with enough work to span multiple CPU ticks.
  const copies = Math.min(2000000, Math.ceil(536870912 / body.length));
  const copyUs = [];
  for (let round = 0; round < warmup + rounds; round++) {
    input.fill(0);
    const before = process.threadCpuUsage();
    for (let i = 0; i < copies; i++) input.set(body);
    const { user, system } = process.threadCpuUsage(before);
    assert.ok(body.equals(input.subarray(0, body.length)));
    if (round >= warmup) copyUs.push(user + system);
  }
  cases.push({ label, records, bytes: body.length, iterations, samples, copies, copyUs });
}

for (const long of [false, true]) {
  const rows = wireRows(long);
  for (const n of [32, 256, 1024, 4000]) compare(long ? "long" : "normal", rows.slice(0, n));
}
for (const [label, duration_ms] of [["repeated", 159], ["excluded", 160], ["extended", 16384]]) {
  compare(label, Array(4000).fill({ cached: false, status: 200, duration_ms }));
}
console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, names, warmup, rounds, cases }, null, 2));
