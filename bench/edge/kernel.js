// Replay the same bounded input windows without Fetch, networking or a producer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { edgeInputs, serialize } from "./inputs.js";
import { rotateKeys } from "../groups/line-inputs.js";
import { median } from "../groups/shared-stats.js";
import { groupWindow } from "../../examples/groups/http.js";

function bind(directory, symbol) {
  const module = new WebAssembly.Module(readFileSync("build/" + directory + "/worker.wasm"));
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base.value;
  const buffer = api.memory.buffer;
  const result = new Uint32Array(buffer, base, 132);
  const args = new Uint32Array(buffer, base + 528, 8);
  const input = new Uint8Array(buffer, base + 576, groupWindow);
  args[4] = input.byteOffset;
  const run = api["akashi::analytics::" + symbol];
  return {
    result,
    apply(block, copyOnly) {
      input.set(block);
      args[6] = block.length;
      if (!copyOnly) run(base, base + 544, base + 528, base + 532);
      return result[0];
    },
  };
}

const scalar = bind("edge", "process");
const vector = bind("edge-fast", "vector::reduce");
const fixture = edgeInputs(true)[12];
const iterations = { copy: 4000, scalar: 40, vector: 40 };
const rounds = 9;
const results = [];
for (const layout of ["ordered", "reversed", "rotating"]) {
  const rows = layout === "ordered" ? fixture.rows
    : layout === "rotating" ? fixture.rows.map(rotateKeys) : fixture.rows.map(row => rotateKeys(row, 5));
  const body = Buffer.from(serialize(rows, "analytics"));
  const windows = [];
  for (let start = 0; start < body.length;) {
    const end = body.lastIndexOf(10, start + groupWindow - 1) + 1;
    assert.ok(end > start);
    const block = body.subarray(start, end);
    scalar.apply(block, false);
    vector.apply(block, false);
    assert.deepEqual(vector.result, scalar.result);
    windows.push(block);
    start = end;
  }
  const times = { copy: [], scalar: [], vector: [] };
  const order = Object.keys(times);
  for (let round = -3; round < rounds; round++) {
    for (const name of order) {
      const kernel = name === "scalar" ? scalar : vector;
      let count = 0;
      const start = process.threadCpuUsage();
      for (let i = 0; i < iterations[name]; i++) {
        for (const block of windows) count += kernel.apply(block, name === "copy");
      }
      const { user, system } = process.threadCpuUsage(start);
      const us = (user + system) / iterations[name];
      if (name !== "copy") assert.equal(count, iterations[name] * rows.length);
      if (round >= 0) times[name].push(+us.toFixed(2));
    }
    order.push(order.shift());
  }
  const medianUs = Object.fromEntries(Object.entries(times).map(([k, v]) => [k, median(v)]));
  results.push({ layout, bytes: body.length, windows: windows.length, times, medianUs });
}
console.log(JSON.stringify({ node: process.version, clock: "thread CPU", iterations, rounds, results }, null, 2));
