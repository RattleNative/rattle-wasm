// Report within-round ratios so variation between processes has less
// influence on the comparison. Keep absolute medians in the original unit.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { layouts, names } from "./batched-cases.js";
import { batchedInputs } from "./batched-inputs.js";
import { memoryPercentiles, sampleGroups, sampledCpu, samplesByRun } from "../staging/sampled.js";

const read = name => JSON.parse(readFileSync(new URL("../results/group-batched-" + name + ".json", import.meta.url)));
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
const percent = ratio => (100 * (ratio - 1)).toFixed(1) + "%";
const median = values => {
  const sorted = values.toSorted((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
};

function compare(size, layout, runs) {
  const medians = names.map((_, i) => median(runs.map(times => times[i])).toFixed(2));
  const changes = names.slice(1).map((_, i) => {
    const ratios = runs.map(times => times[i + 1] / times[0]);
    return percent(median(ratios)) + " (" + ratios.filter(r => r < 1).length + "/" + runs.length + ")";
  });
  row(size, layout, ...medians, ...changes);
}

const kernel = read("kernel");
assert.deepEqual(kernel.names, names);
for (const { layout, runs } of kernel.samples) {
  assert.equal(runs.length, kernel.rounds);
  compare("resident", layout, runs);
}
console.log();
const local = ["one", "two", "three"].map(tag => read("http-" + tag));
for (const { kib } of local[0].cases) {
  for (const layout of layouts) {
    const samples = local.flatMap(trial => {
      const { runs } = trial.cases.find(c => c.kib === kib);
      const groups = names.map(name => runs[layout + "-" + name]);
      assert.ok(groups.every(g => g.length === trial.rounds));
      return groups[0].map((_, i) => groups.map(g => g[i].main_cpu_us));
    });
    compare(kib, layout, samples);
  }
}

const fixtures = batchedInputs();
const trials = ["a4", "b8", "c8", "d4"].map(read);
const metrics = read("metrics");
function cpu(rows) {
  const samples = sampledCpu(rows, fixtures);
  assert.equal(samples.length, fixtures.length);
  assert.equal(samples.reduce((n, sample) => n + sample.count, 0), rows.length);
  return Object.fromEntries(samples.map(sample => [sample.label, sample]));
}
const all = cpu(metrics);
const warm = cpu(metrics.filter(r => r.startupCpuTimeUs === 0));
const split = samplesByRun(metrics, trials).map(r => cpu(r.group.filter(s => s.startupCpuTimeUs === 0)));
console.log();
for (const { label, group } of sampleGroups(metrics, fixtures)) {
  const control = label.split("-")[0] + "-ordered";
  const a = warm[control], b = warm[label];
  const wins = split.filter(run => run[label].meanUs < run[control].meanUs).length;
  row(label, all[label].count, all[label].meanUs.toFixed(1), b.count, b.meanUs.toFixed(1),
    label === control ? "–" : percent(b.meanUs / a.meanUs),
    label === control ? "–" : wins + "/4", [b.p50Us, b.p95Us].join(" / "),
    memoryPercentiles(group).map(v => (v / 2 ** 20).toFixed(3)).join(" / "));
}

console.log();
for (const clients of [4, 8]) {
  const timed = trials.filter(t => t.clients === clients).flatMap(t => t.samples.filter(s => s.phase === "timed"));
  for (const layout of layouts) {
    const columns = names.map(name => {
      const samples = timed.filter(s => s.label === layout + "-" + name);
      assert.equal(samples.length, 12 * clients);
      assert.ok(samples.every(s => s.ok && s.outcome === "ok"));
      const ms = samples.map(s => s.ms).sort((a, b) => a - b);
      return [0.5, 0.95].map(p => ms[Math.ceil(p * ms.length) - 1].toFixed(1)).join(" / ");
    });
    row(clients, layout, ...columns);
  }
}
