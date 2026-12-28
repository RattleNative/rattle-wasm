import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sampleGroups, sampledCpu, sampledResources, samplesByRun } from "../staging/sampled.js";
import { edgeInputs, populations as operations, sharedPopulations } from "../edge/inputs.js";
import { edgeFastNames, edgeNames } from "../staging/variants.js";
import { formatInputs, formats as groupNames, populations as distributions } from "./format-inputs.js";
import { largeSizes, sizes, sizeInputs } from "./size-inputs.js";
import { pairedTimes, validateFormats } from "./format-stats.js";
import { median } from "./shared-stats.js";

const small = process.argv.includes("--sizes");
const large = process.argv.includes("--large");
const shared = process.argv.includes("--edge-shared");
const fast = shared || process.argv.includes("--edge-fast");
const edge = fast || process.argv.includes("--edge");
const isolated = !shared && (edge || large);
const formats = fast ? edgeFastNames : edge ? edgeNames : groupNames;
const variant = shared ? "edge-shared" : fast ? "edge-fast" : edge ? "edge" : large ? "large" : small ? "sizes" : "formats";
const populations = shared ? sharedPopulations : edge ? operations : large ? largeSizes : small ? sizes : distributions;
const directory = process.argv.slice(2).find(arg => !arg.startsWith("--"));
const load = tag => JSON.parse(readFileSync(directory ? join(directory, tag + ".json")
  : new URL("../results/group-" + variant + "-" + tag + ".json", import.meta.url)));
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
const round = v => v.toFixed(2);
const inputs = edge ? edgeInputs(fast, shared) : small || large ? sizeInputs(undefined, populations) : formatInputs();
if (!small && !shared) {
  const { rounds, requests, cases } = load("local");
  assert.deepEqual([rounds, requests, cases.length], [4, 96, 8]);
  console.log(fast ? "Local operation, clients, JS, scalar, vector, fused (CPU us / peak RSS MiB)"
    : edge ? "Local operation, clients, JS JSON, Wasm JSON, JS compact, Wasm compact (CPU us / peak RSS MiB)"
    : "Local population, clients, JS JSONL, Wasm JSONL, gzip, compact (CPU us / peak RSS MiB)");
  for (const [i, { population, clients, runs }] of cases.entries()) {
    assert.equal(population, populations[i >> 1]);
    assert.equal(clients, i % 2 ? 8 : 1);
    row(population, clients, ...formats.map(name => {
      const batch = runs[name];
      assert.equal(batch.length, rounds);
      assert.ok(batch.every(r => r.hits === (isolated ? null : name === "gzip" ? 0 : requests / clients)));
      return median(batch.map(r => r.main_cpu_us)).toFixed(1) + " / " + round(median(batch.map(r => r.peak_kib)) / 1024);
    }));
  }
  if (process.argv.includes("--local")) process.exit(0);
}

const runs = ["a4", "b8", "c8", "d4"].map(load);
assert.deepEqual(runs.map(r => r.clients), [4, 8, 8, 4]);
const bursts = runs.flatMap(r => validateFormats(r, inputs, shared ? "edgepool" : edge ? "edge" : variant));
const timed = bursts.flatMap(b => b.samples);
const metrics = load("metrics");
const byRun = samplesByRun(metrics, runs);
const groups = [...sampleGroups(metrics, inputs)];
// A warm-up may go unsampled. All timed arms must have observations.
const byCell = new Map(groups.map(c => [Number(c.label), c.group]));
assert.ok(inputs.every((input, id) => ((isolated || shared) && input.warm) || byCell.has(id)));
assert.equal(groups.reduce((n, c) => n + c.group.length, 0), metrics.length);
for (const [id, observations] of byCell) {
  const expected = shared ? "edgepool" : isolated ? inputs[id].arm : variant;
  const js = ["jsrows", "jsplain", "jspacked"].includes(expected);
  assert.ok(observations.every(s => s.variant === expected && s.wasmMemoryBytes === (shared ? 3 * 65536 : js ? 0 : 65536)));
}
const resources = sampledResources(groups.filter(c => !inputs[Number(c.label)].warm).flatMap(c => c.group));
console.log("Timed, reused, first flags, locations, Analytics, timed samples, starts, memory p50/p95 (MiB)");
console.log(timed.length, timed.filter(s => s.reused).length, timed.filter(s => s.first).length,
  [...new Set(timed.map(s => s.colo))], metrics.length, resources.count, resources.starts,
  ...resources.memoryBytes.map(b => round(b / 2 ** 20)));
const cpu = data => new Map(sampledCpu(data, inputs).map(s => [Number(s.label), s]));
const all = cpu(metrics);
console.log("Population, arm, bytes, producer CPU (us), encode/write/wait/total p50 and total p95 (ms), Worker samples, CPU mean/p50/p95 and GC mean (us)");
for (const [id, f] of inputs.entries()) {
  if (f.warm) continue;
  const values = timed.filter(s => s.cell === id);
  assert.equal(values.length, 72);
  const { count, meanUs, p50Us, p95Us } = all.get(id);
  const { meanGcUs } = sampledResources(byCell.get(id));
  const total = values.map(s => s.ms).sort((a, b) => a - b);
  row(f.population, f.arm, f.bytes, median(values.map(s => s.producerUs)), round(median(values.map(s => s.encodedMs))),
    round(median(values.map(s => s.sentMs - s.readyMs))), round(median(values.map(s => s.headersMs - s.sentMs))),
    round(median(total)), round(total[Math.ceil(0.95 * total.length) - 1]), count, meanUs.toFixed(1), p50Us, p95Us, meanGcUs.toFixed(1));
}
if (isolated) {
  console.log("Population, arm, isolate memory p50/p95 (MiB), GC observations, full GCs, starts, Wasm bytes");
  for (const [id, input] of inputs.entries()) {
    if (input.warm) continue;
    const r = sampledResources(byCell.get(id));
    row(input.population, input.arm, ...r.memoryBytes.map(b => round(b / 2 ** 20)),
      r.withGc, r.fullGc, r.starts, r.wasmBytes[0]);
  }
}
console.log("Population, treatment minus control, paired total gaps (ms) and wins for 4, 8 and all clients");
for (const [i, population] of populations.entries()) {
  for (const [t, c] of [[1, 0], [2, edge ? 0 : 1], [3, 1], [3, 2], [3, 0]]) {
    row(population, formats[t] + " - " + formats[c], ...[4, 8, 0].map(n => {
      const pairs = bursts.filter(b => !n || b.samples.length === n);
      const { medianMs, wins, count } = pairedTimes(pairs, 4 * i + t, 4 * i + c);
      return round(medianMs) + " (" + wins + "/" + count + ")";
    }));
  }
}
console.log(fast ? "Run, operation, mean Worker CPU (us) in arm order, JS / fused, vector / fused, JS / scalar and JS / vector"
  : edge ? "Run, operation, mean Worker CPU (us) in arm order, JS JSON / Wasm compact, JS compact / Wasm compact and JS JSON / Wasm JSON"
  : "Run, population, mean Worker CPU (us) in arm order, JS / compact, JSONL / compact and JS / JSONL");
for (const [i, { group }] of [...byRun, { group: metrics }].entries()) {
  const means = cpu(group);
  for (const [p, population] of populations.entries()) {
    // A short run may have no sampled invocations for an individual arm.
    const v = formats.map((_, j) => means.get(4 * p + j)?.meanUs);
    const display = n => Number.isFinite(n) ? round(n) : "n/a";
    row(i === 4 ? "all" : i + 1, population, ...v.map(display), display(v[0] / v[3]), display(v[edge ? 2 : 1] / v[3]), display(v[0] / v[1]),
      ...(fast ? [display(v[0] / v[2])] : []));
  }
}
