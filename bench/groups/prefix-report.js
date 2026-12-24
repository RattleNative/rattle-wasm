// Compare synchronous loops and full requests separately. Within-round
// ratios reduce sensitivity to speed changes between fresh processes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { implementations, prefixInputs, prefixSizes } from "./prefix-inputs.js";
import { memoryPercentiles, sampleGroups, sampledCpu, samplesByRun } from "../staging/sampled.js";

const read = name => JSON.parse(readFileSync(new URL("../results/group-prefix-" + name + ".json", import.meta.url)));
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
const percent = ratio => (Math.round(1000 * (ratio - 1)) / 10).toFixed(1) + "%";
const median = values => {
  const sorted = values.toSorted((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return (sorted[i] + sorted[sorted.length - 1 - i]) / 2;
};

function compare(size, n, runs) {
  const medians = runs[0].map((_, i) => median(runs.map(times => times[i])).toFixed(2));
  const ratios = runs.map(([direct, bins]) => bins / direct);
  const wins = ratios.filter(r => r < 1).length;
  const js = runs[0].length === 3 ? [median(runs.map(([, auto, hono]) => hono / auto)).toFixed(2) + "×"] : [];
  row(size, n, ...medians, percent(median(ratios)), wins + "/" + runs.length, ...js);
}

const kernel = read("kernel");
for (const { n, layout, runs } of kernel.cases) {
  assert.equal(runs.length, kernel.rounds);
  compare(layout, n, runs);
}
console.log();
const local = ["one", "two", "three"].map(tag => read("http-" + tag));
for (const { kib } of local[0].cases) {
  for (const n of prefixSizes) {
    const samples = local.flatMap(trial => {
      const { runs } = trial.cases.find(c => c.kib === kib);
      const groups = implementations.map(name => runs[name + "-" + n]);
      assert.ok(groups.every(g => g.length === trial.rounds));
      return groups[0].map((_, i) => groups.map(g => g[i].main_cpu_us));
    });
    compare(kib, n, samples);
  }
}

const fixtures = prefixInputs();
const trials = ["a4", "b8", "c8", "d4"].map(read);
const metrics = read("metrics");
function stats(rows) {
  const samples = sampledCpu(rows, fixtures);
  assert.equal(samples.length, fixtures.length);
  assert.equal(samples.reduce((n, s) => n + s.count, 0), rows.length);
  return Object.fromEntries(samples.map(s => [s.label, s]));
}
const all = stats(metrics);
const warm = rows => stats(rows.filter(r => r.startupCpuTimeUs === 0));
const pooled = warm(metrics);
const split = samplesByRun(metrics, trials).map(r => warm(r.group));
console.log();
for (const { label, group } of sampleGroups(metrics, fixtures)) {
  const sample = pooled[label];
  row(label, all[label].count, all[label].meanUs.toFixed(1), sample.count, sample.meanUs.toFixed(1),
    [sample.p50Us, sample.p95Us].join(" / "), memoryPercentiles(group).map(v => (v / 2 ** 20).toFixed(3)).join(" / "));
}
console.log();
for (const n of prefixSizes) {
  const [direct, auto, hono] = implementations.map(name => name + "-" + n);
  const wins = key => split.filter(run => run[auto].meanUs < run[key].meanUs).length + "/" + split.length;
  row(n, percent(pooled[auto].meanUs / pooled[direct].meanUs), wins(direct),
    (pooled[hono].meanUs / pooled[auto].meanUs).toFixed(2) + "×", wins(hono));
}
console.log();
for (const clients of [4, 8]) {
  const timed = trials.filter(t => t.clients === clients).flatMap(t => t.samples.filter(s => s.phase === "timed"));
  for (const n of prefixSizes) {
    const columns = implementations.map(name => {
      const samples = timed.filter(s => s.label === name + "-" + n);
      assert.equal(samples.length, 12 * clients);
      assert.ok(samples.every(s => s.ok && s.outcome === "ok"));
      const ms = samples.map(s => s.ms).sort((a, b) => a - b);
      return [0.5, 0.95].map(p => ms[Math.ceil(p * ms.length) - 1].toFixed(1)).join(" / ");
    });
    row(clients, n, ...columns);
  }
}
