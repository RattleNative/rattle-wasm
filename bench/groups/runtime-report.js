import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { groupWindow } from "../../examples/groups/http.js";
import { sampleGroups, sampledCpu, sampledResources, samplesByRun } from "../staging/sampled.js";
import { runtimeNames } from "../staging/variants.js";
import { runtimeInputs } from "./runtime-inputs.js";
import { durations } from "./upload-stats.js";

const directory = process.argv[2];
const load = tag => JSON.parse(readFileSync(directory ? join(directory, tag + ".json")
  : new URL("../results/group-runtime-" + tag + ".json", import.meta.url)));
const inputs = runtimeInputs();
const runs = ["a4", "b8", "c8", "d4"].map(load);
const metrics = load("metrics");
const labels = ["normal", "long"];
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
const rank = (values, p = 0.5) => values.toSorted((a, b) => a - b)[Math.ceil(p * values.length) - 1];

assert.deepEqual(runs.map(r => r.clients), [4, 8, 8, 4]);
for (const { samples, clients, rounds, node } of runs) {
  assert.equal(node, runs[0].node);
  assert.equal(rounds, 4);
  assert.equal(samples.length, 40 * clients);
  for (const [i, s] of samples.entries()) {
    const burst = Math.floor(i / clients);
    const round = Math.floor(burst / 8) - 1;
    const pos = burst % 4;
    const side = Math.floor(burst / 4) % 2;
    const index = round < 0 ? pos : (round + [0, 1, 3, 2][pos]) % 4;
    assert.equal(s.variant, runtimeNames[index]);
    assert.equal(s.label, round < 0 ? labels[side] + "-warm" : labels[(side + round) % 2]);
    assert.equal(s.phase, round < 0 ? "warmup" : "timed");
    assert.equal(s.position, pos);
    assert.equal(s.index, i);
    assert.equal(s.lane, i % clients);
    assert.equal(s.round, round);
    assert.ok(s.ok && s.status === 200 && s.outcome === "ok" && s.mode === "pooled");
    assert.ok(Object.values(durations(s)).every(n => Number.isFinite(n) && n >= 0));
    assert.ok(["hit", "miss", "sized"].includes(s.spare));
    if (s.variant === "wasmbase") assert.equal(s.spare, "sized");
    if (s.variant === "jsrows") assert.notEqual(s.spare, "sized");
  }
}

const timed = runs.flatMap(run => run.samples.filter(s => s.phase === "timed"));
console.log("Timed requests, socket reuse, first flags, locations");
console.log(timed.length, timed.filter(s => s.reused).length, timed.filter(s => s.first).length,
  [...new Set(timed.map(s => s.colo))]);

// Count explicit initial BYOB backing allocations only. The hint is exact
// for these requests. The runtime can still allocate views and stream state.
console.log("Clients, Worker, input, n, hits, misses, sized, mean fresh BYOB bytes, p50 / p95 client ms");
for (const clients of [4, 8, "all"]) {
  const samples = runs.filter(r => clients === "all" || r.clients === clients)
    .flatMap(r => r.samples.filter(s => s.phase === "timed"));
  for (const name of runtimeNames) {
    for (const label of labels) {
      const group = samples.filter(s => s.variant === name && s.label === label);
      const counts = ["hit", "miss", "sized"].map(type => group.filter(s => s.spare === type).length);
      const fixture = inputs.find(f => f.label === label);
      const length = name === "jsrows" ? fixture.json.body.length : fixture.wasm.body.length;
      const fresh = counts[1] * 4 * groupWindow + counts[2] * (length + 1);
      const times = group.map(s => s.ms);
      row(clients, name, label, group.length, ...counts, Math.round(fresh / group.length),
        rank(times).toFixed(2), rank(times, 0.95).toFixed(2));
    }
  }
}

const byRun = samplesByRun(metrics, runs).map(({ group }) => {
  const cases = [...sampleGroups(group, inputs)];
  assert.equal(cases.reduce((sum, c) => sum + c.group.length, 0), group.length);
  return cases.filter(c => labels.includes(c.label)).flatMap(c => c.group);
});
const observations = byRun.flat();
assert.ok(observations.every(r => runtimeNames.includes(r.variant)));
console.log("Analytics samples, warm-ups excluded, timed samples, timed startups");
console.log(metrics.length, metrics.length - observations.length, observations.length,
  observations.filter(r => r.startupCpuTimeUs > 0).length);
console.log("Clients, Worker, input, n, CPU mean / p50 / p95 (us), GC mean (us), GC samples, full GCs, memory p50 / p95 (MiB)");
for (const clients of [4, 8, "all"]) {
  const samples = byRun.filter((_, i) => clients === "all" || clients === runs[i].clients).flat();
  for (const name of runtimeNames) {
    const rows = samples.filter(r => r.variant === name);
    const cpu = sampledCpu(rows, inputs);
    assert.equal(cpu.length, 2);
    for (const { label, group } of sampleGroups(rows, inputs)) {
      const { count, meanUs, p50Us, p95Us } = cpu.find(s => s.label === label);
      const resources = sampledResources(group);
      row(clients, name, label, count, meanUs.toFixed(1), p50Us, p95Us, resources.meanGcUs.toFixed(1),
        resources.withGc, resources.fullGc, ...resources.memoryBytes.map(n => (n / 2 ** 20).toFixed(2)));
    }
  }
}

console.log("Run, input, weighted mean CPU in Worker order (us)");
for (const [i, rows] of byRun.entries()) {
  for (const label of labels) {
    row(i + 1, label, ...runtimeNames.map(name =>
      sampledCpu(rows.filter(r => r.variant === name), inputs).find(c => c.label === label)?.meanUs.toFixed(1) ?? "n/a"));
  }
}

if (!directory) {
  const { rounds, requests, cases } = load("local");
  const median = values => {
    const sorted = values.toSorted((a, b) => a - b);
    return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
  };
  console.log("Local distribution, clients, Worker, median main thread CPU (us), median peak RSS (MiB), hits, requests");
  for (const { label, clients, runs } of cases) {
    for (const name of runtimeNames) {
      const group = runs[name];
      assert.equal(group.length, rounds);
      row(label, clients, name, median(group.map(r => r.main_cpu_us)).toFixed(1),
        (median(group.map(r => r.peak_kib)) / 1024).toFixed(2),
        group.reduce((n, r) => n + r.hits, 0), rounds * requests);
    }
  }
}
