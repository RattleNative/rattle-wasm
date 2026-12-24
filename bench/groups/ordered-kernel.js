// Keep a whole 16 KiB batch resident during measurement. Time just the
// synchronous entry point and its result write on the calling thread.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { orderedInputs } from "./ordered-inputs.js";
import { layouts as orderedLayouts } from "./ordered-cases.js";
import { batchedInputs } from "./batched-inputs.js";
import { layouts as batchedLayouts, names as batchedNames } from "./batched-cases.js";

const batched = process.argv.includes("--batched");
const suite = batched ? "batched" : "ordered";
const layouts = batched ? batchedLayouts : orderedLayouts;
const names = batched ? batchedNames : ["g16", "ordered"];
const schedule = batched
  ? [[0, 1, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0], [0, 2, 1], [1, 0, 2]]
  : [[0, 1], [1, 0]];

const module = new WebAssembly.Module(readFileSync("build/groups-" + suite + ".wasm"));
const api = new WebAssembly.Instance(module).exports;
const base = api.__input_base.value;
const words = new Uint32Array(api.memory.buffer, base);
const input = new Uint8Array(api.memory.buffer, base + 576, 16384);
words[136] = input.byteOffset;
words[138] = input.length;
const calls = names.map(name => api["akashi::" + name + "::aggregate"]);
const iterations = 2048;
const rounds = 48;
const warmup = 12;
const samples = [];
const fixtures = batched ? batchedInputs(16) : orderedInputs(16);
for (const layout of layouts) {
  const { body, expected } = fixtures.find(f => f.label === layout + (batched ? "-ordered" : "-standard"));
  const { records, groups } = JSON.parse(expected);
  const answer = [records, ...groups.flatMap(g => [g.count, g.sum, g.min, g.max])].map(BigInt);
  const bytes = Buffer.from(body);
  assert.equal(bytes.length, input.length);
  input.set(bytes);
  const runs = [];
  for (let r = 0; r < warmup + rounds; r++) {
    const times = [];
    for (const i of schedule[r % schedule.length]) {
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
writeFileSync("build/group-" + suite + "-kernel.json", JSON.stringify({
  node: process.version, v8: process.versions.v8, names, iterations, rounds, warmup, samples,
}, null, 2) + "\n");
