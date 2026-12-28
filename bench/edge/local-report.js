import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { median } from "../groups/shared-stats.js";
import { edgeInputs } from "./inputs.js";

const read = file => JSON.parse(readFileSync(new URL("../results/group-edge-" + file + ".json", import.meta.url)));
const kernel = read("shared-kernel");
const windows = read("windows");
const bytes = edgeInputs(true, true)[8].bytes;
assert.deepEqual(kernel.results.map(r => r.layout), ["ordered", "reversed", "rotating"]);
console.log("Layout, copy, scalar and SIMD median CPU (us), scalar / SIMD");
for (const { layout, bytes: length, windows: count, times, medianUs } of kernel.results) {
  assert.deepEqual([length, count], [bytes, 20]);
  for (const name of ["copy", "scalar", "vector"]) {
    assert.equal(times[name].length, kernel.rounds);
    assert.ok(times[name].every(n => Number.isFinite(n) && n > 0));
    assert.equal(median(times[name]), medianUs[name]);
  }
  console.log(layout, medianUs.copy, medianUs.scalar, medianUs.vector, (medianUs.scalar / medianUs.vector).toFixed(2));
}

assert.deepEqual([windows.cases.length, windows.rounds, windows.requests, windows.warmup], [4, 8, 96, 48]);
console.log("Layout, clients, single and batch CPU (us) / peak RSS (MiB), paired CPU change and wins");
for (const [i, c] of windows.cases.entries()) {
  assert.deepEqual([c.population, c.clients, c.bytes], [i < 2 ? "ordered" : "rotating", i % 2 ? 8 : 1, bytes]);
  const columns = [c.population, c.clients];
  for (const runs of [c.runs.single, c.runs.batch]) {
    assert.equal(runs.length, windows.rounds);
    assert.ok(runs.every(r => Number.isFinite(r.main_cpu_us) && r.main_cpu_us > 0 &&
      Number.isSafeInteger(r.peak_kib) && r.peak_kib > 0 && r.hits === null));
    columns.push(median(runs.map(r => r.main_cpu_us)).toFixed(1),
      (median(runs.map(r => r.peak_kib)) / 1024).toFixed(2));
  }
  const changes = c.runs.batch.map((r, j) => 100 * (r.main_cpu_us / c.runs.single[j].main_cpu_us - 1));
  console.log(...columns, median(changes).toFixed(1) + "%", changes.filter(n => n < 0).length);
}
