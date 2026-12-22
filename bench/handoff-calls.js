// Replay the exact prefix and final slices from a 1 MiB upload without Fetch.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindSharedReport } from "../examples/events/binding.js";
import { statsInputs } from "./staging/stats.js";

const code = readFileSync("build/fused-hybrid.wasm");
const api = new WebAssembly.Instance(new WebAssembly.Module(code)).exports;
const report = bindSharedReport(api, "latency");
const memory = api.memory.buffer;
assert.equal(memory.byteLength, 65536);
const width = report.capacity + 1;
const scratch = new Uint8Array(memory, memory.byteLength - width);
const finalScratch = scratch.subarray(1);
const bytes = new TextEncoder().encode(statsInputs[1].body);
const blocks = [];
let start = 0;
while (bytes.length - start >= width) {
  const block = bytes.subarray(start, start + width);
  const consumed = block.lastIndexOf(10) + 1;
  assert.ok(consumed);
  assert.equal(report.prefix(block).consumed, consumed);
  blocks.push(block);
  start += consumed;
}
const tail = bytes.subarray(start);
const empty = new Uint8Array();

function copy(block, target) {
  target.set(block);
  return target[0] + target[block.length - 1];
}

function replay(call, final, blank) {
  let total = 0;
  for (const block of blocks) {
    const part = call(blank ? empty : block);
    total += part.records + part.matched + part.sum + part.consumed;
  }
  const last = final(blank ? empty : tail);
  return total + last.records + last.matched + last.sum;
}

const expected = JSON.parse(statsInputs[1].expected);
const jobs = [
  ["copy", 256, [...blocks, tail].reduce((n, b) => n + b[0] + b.at(-1), 0), () => {
    let sum = 0;
    for (const block of blocks) sum += copy(block, scratch);
    return sum + copy(tail, finalScratch);
  }],
  ["empty", 2048, 0, () => replay(report.prefix, report.aggregate, true)],
  ["full", 16, expected.records + expected.matched + expected.sum + start,
    () => replay(report.prefix, report.aggregate, false)],
];
const samples = Object.fromEntries(jobs.map(([key]) => [key, []]));
for (let round = 0; round < 24; round++) {
  for (const [key, calls, check, run] of jobs) {
    let sum = 0;
    const begin = process.hrtime.bigint();
    for (let i = 0; i < calls; i++) sum += run();
    const us = Number(process.hrtime.bigint() - begin) / calls / 1000;
    assert.equal(sum, check * calls);
    if (round >= 6) samples[key].push(+us.toFixed(3));
  }
  jobs.push(jobs.shift());
}
const medianUs = {};
for (const [key, group] of Object.entries(samples)) {
  const sorted = group.toSorted((a, b) => a - b);
  medianUs[key] = +((sorted[8] + sorted[9]) / 2).toFixed(4);
}
const result = {
  cpu: cpus()[0].model, node: process.version, moduleBytes: code.length, bytes: bytes.length,
  prefixes: blocks.length, width, tail: tail.length, medianUs, samples,
};
console.log(medianUs);
writeFileSync("build/handoff-calls.json", JSON.stringify(result, null, 2) + "\n");
