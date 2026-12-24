// Time paired reductions over identical resident windows. Vary the number
// of matching ranges without changing the JSON layout or predicate cost.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { ranges, sizes } from "./limits.js";

const warmup = 8;
const rounds = 32;
const records = 256;
const iterations = 512;
const cases = [];
const distributions = {
  spread: i => (i * 73) % 193,
  low: i => i % 10,
  high: i => 150 + i % 10,
  outside: i => 160 + i % 33,
};

for (const n of sizes) {
  const wasm = readFileSync("build/group-prefix/" + n + ".wasm");
  const api = new WebAssembly.Instance(new WebAssembly.Module(wasm)).exports;
  const base = api.__input_base.value;
  const input = new Uint8Array(api.memory.buffer, base + 576, records * 64);
  const result = new BigUint64Array(api.memory.buffer, base, 1 + n * 4);
  new Uint32Array(api.memory.buffer, base + 544, 4).set([input.byteOffset, 0, input.length, 0]);
  const candidate = n >= 8 ? "auto" + n : "prefix";
  const calls = ["ordered", candidate].map(name => api["akashi::" + name + "::aggregate"]);
  for (const [layout, value] of Object.entries(distributions)) {
    const rows = Array.from({ length: records }, (_, i) => ({
      cached: i % 11 === 0, status: i % 7 ? 200 : 500, duration_ms: value(i),
    }));
    const body = Buffer.from(rows.map(row => JSON.stringify(row).padEnd(63) + "\n").join(""));
    const answer = [records, ...ranges(n).flatMap(([lo, hi]) => {
      const values = rows.filter(r => !r.cached && r.status === 200 && lo <= r.duration_ms && r.duration_ms <= hi)
        .map(r => r.duration_ms);
      if (!values.length) return [0, 0, 0, 0];
      return [values.length, values.reduce((a, b) => a + b), Math.min(...values), Math.max(...values)];
    })].map(BigInt);
    input.set(body);
    const runs = [];
    for (let r = 0; r < warmup + rounds; r++) {
      const pair = [];
      for (const i of [r % 2, 1 - r % 2]) {
        const call = calls[i];
        const start = process.threadCpuUsage();
        for (let j = 0; j < iterations; j++) call(base, base + 544);
        const elapsed = process.threadCpuUsage(start);
        pair[i] = (elapsed.user + elapsed.system) * 1000 / (iterations * records);
        assert.deepEqual([...result], answer);
        assert.ok(body.equals(input));
      }
      if (r >= warmup) runs.push(pair);
    }
    cases.push({ n, layout, candidate, runs });
    const sorted = runs.map(([a, b]) => b / a).sort((a, b) => a - b);
    const ratio = (sorted[rounds / 2 - 1] + sorted[rounds / 2]) / 2;
    console.log(n, layout, (100 * (ratio - 1)).toFixed(1) + "%", sorted.filter(v => v < 1).length, "/", rounds);
  }
}
writeFileSync("build/group-prefix/kernel.json", JSON.stringify({
  node: process.version, v8: process.versions.v8, records, iterations, warmup, rounds, cases,
}, null, 2) + "\n");
