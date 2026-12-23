// Reproduce the grouped stage tables from the recorded runs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { memoryPercentiles, sampleGroups, sampledCpu } from "../staging/sampled.js";
import { phaseInputs } from "./phase-inputs.js";
import { steps } from "./steps.js";

const read = name => JSON.parse(readFileSync(new URL("../results/group-phases-" + name + ".json", import.meta.url)));
const local = ["one", "two", "three"].map(name => read("http-" + name));
const median = values => {
  const sorted = values.toSorted((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
};
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
for (const { kib } of local[0].cases) {
  for (const metric of ["main_cpu_us", "wall_us"]) {
    row(kib, metric, ...steps.map(step => {
      const runs = local.flatMap(trial => {
        const samples = trial.cases.find(c => c.kib === kib).runs[step];
        assert.equal(samples.length, trial.rounds);
        return samples.map(s => s[metric]);
      });
      return median(runs).toFixed(2);
    }));
  }
}

// Subtract adjacent controls within each round, before combining trials.
// A negative lower quartile can flag a difference below timing noise.
console.log();
for (const { kib } of local[0].cases) {
  for (const [i, after] of steps.slice(1, 5).entries()) {
    const before = steps[i];
    const deltas = local.flatMap(trial => {
      const { runs } = trial.cases.find(c => c.kib === kib);
      return runs[after].map((r, j) => r.main_cpu_us - runs[before][j].main_cpu_us);
    }).sort((a, b) => a - b);
    const quartiles = [0.25, 0.75].map(p => deltas[Math.ceil(p * deltas.length) - 1].toFixed(1));
    row(kib, after + " − " + before, median(deltas).toFixed(1), quartiles.join(" / "),
      deltas.filter(d => d > 0).length + " / " + deltas.length);
  }
}

const fixtures = phaseInputs();
const runs = ["a4", "b8", "c8", "d4"].map(read);
const analytics = read("metrics");
const byStep = [...sampleGroups(analytics, fixtures)];
assert.equal(byStep.reduce((n, r) => n + r.group.length, 0), analytics.length);
const cpu = sampledCpu(analytics, fixtures);
const warm = sampledCpu(analytics.filter(r => r.startupCpuTimeUs === 0), fixtures);
console.log();
for (const { label, group } of byStep) {
  const { meanUs, p50Us, p95Us } = cpu.find(r => r.label === label);
  const withoutStart = warm.find(r => r.label === label);
  row(label, group.length, group.length - withoutStart.count,
    meanUs.toFixed(1), withoutStart.meanUs.toFixed(1), [p50Us, p95Us].join(" / "),
    memoryPercentiles(group).map(v => (v / 2 ** 20).toFixed(3)).join(" / "));
}

function percentiles(values) {
  const sorted = values.sort((a, b) => a - b);
  return [0.5, 0.95].map(p => sorted[Math.ceil(p * sorted.length) - 1].toFixed(3)).join(" / ");
}
console.log();
for (const clients of [4, 8]) {
  const timed = runs.filter(r => r.clients === clients).flatMap(r => r.samples.filter(s => s.phase === "timed"));
  for (const step of steps) {
    const samples = timed.filter(s => s.label === step);
    assert.equal(samples.length, 12 * clients);
    assert.ok(samples.every(s => s.ok && s.outcome === "ok" && s.headersMs >= 0 && s.headersMs <= s.ms));
    row(clients, step, percentiles(samples.map(s => s.ms)), percentiles(samples.map(s => s.headersMs)),
      percentiles(samples.map(s => s.ms - s.headersMs)), percentiles(samples.map(s => s.wall)));
  }
}
