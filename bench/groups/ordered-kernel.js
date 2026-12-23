// Keep a whole 16 KiB batch resident during measurement. Time just the
// synchronous entry point and its result write on the calling thread.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { orderedInputs } from "./ordered-inputs.js";
import { layouts } from "./ordered-cases.js";

const module = new WebAssembly.Module(readFileSync("build/groups-ordered.wasm"));
const api = new WebAssembly.Instance(module).exports;
const base = api.__input_base.value;
const words = new Uint32Array(api.memory.buffer, base);
const input = new Uint8Array(api.memory.buffer, base + 576, 16384);
words[136] = input.byteOffset;
words[138] = input.length;
const calls = ["g16", "ordered"].map(name => api["akashi::" + name + "::aggregate"]);
const iterations = 2048;
const rounds = 48;
const warmup = 12;
const samples = [];
const fixtures = orderedInputs(16);
for (const layout of layouts) {
  const { body, expected } = fixtures.find(f => f.label === layout + "-standard");
  const { records, groups } = JSON.parse(expected);
  const answer = [records, ...groups.flatMap(g => [g.count, g.sum, g.min, g.max])].map(BigInt);
  const bytes = Buffer.from(body);
  assert.equal(bytes.length, input.length);
  input.set(bytes);
  const runs = [];
  for (let r = 0; r < warmup + rounds; r++) {
    const times = [];
    for (const i of [r % 2, 1 - r % 2]) {
      const call = calls[i];
      const start = process.threadCpuUsage();
      for (let j = 0; j < iterations; j++) call(base, base + 544);
      const elapsed = process.threadCpuUsage(start);
      times[i] = (elapsed.user + elapsed.system) * 1000 / (iterations * records);
      assert.deepEqual([...new BigUint64Array(api.memory.buffer, base, answer.length)], answer);
      assert.ok(bytes.equals(input));
    }
    if (r >= warmup) runs.push(times);
  }
  samples.push({ layout, runs });
}
writeFileSync("build/group-ordered-kernel.json", JSON.stringify({
  node: process.version, v8: process.versions.v8, iterations, rounds, warmup, samples,
}, null, 2) + "\n");
