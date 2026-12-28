import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { groupWindow } from "../../examples/groups/http.js";
import { sampleGroups, sampledCpu, sampledResources, samplesByRun } from "../staging/sampled.js";
import { generatedNames, histogramNames, lineNames, runtimeNames, poolNames } from "../staging/variants.js";
import { runtimeInputs } from "./runtime-inputs.js";
import { durations } from "./upload-stats.js";

const args = process.argv.slice(2);
const studies = { "--generated": generatedNames, "--histogram": histogramNames, "--pool": poolNames, "--lines": lineNames };
const flags = args.filter(arg => arg.startsWith("--"));
assert.ok(flags.length <= 1 && flags.every(flag => Object.hasOwn(studies, flag)), "Choose one comparison");
const [flag] = flags;
const pool = flag === "--pool";
const histogram = flag === "--histogram";
const generated = flag === "--generated";
const lines = generated || flag === "--lines";
const names = studies[flag] ?? runtimeNames;
const prefix = "group-" + (flag?.slice(2) ?? "runtime") + "-";
const directory = args.find(arg => !arg.startsWith("--"));
const load = tag => JSON.parse(readFileSync(directory ? join(directory, tag + ".json")
  : new URL("../results/" + prefix + tag + ".json", import.meta.url)));
const inputs = runtimeInputs(generated);
const runs = (pool ? ["a8", "b8", "c8", "d8"] : ["a4", "b8", "c8", "d4"]).map(load);
const conditions = pool ? ["immediate", "paced"] : [4, 8, "all"];
const axis = pool ? "Upload" : "Clients";
function matches(run, condition) {
  if (pool) return run.paced === (condition === "paced");
  return condition === "all" || run.clients === condition;
}
const metrics = load("metrics");
const labels = ["normal", "long"];
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
const rank = (values, p = 0.5) => values.toSorted((a, b) => a - b)[Math.ceil(p * values.length) - 1];

assert.deepEqual(runs.map(r => r.clients), pool ? [8, 8, 8, 8] : [4, 8, 8, 4]);
if (pool) assert.deepEqual(runs.map(r => r.paced), [false, true, true, false]);
for (const { samples, clients, rounds, node, paced } of runs) {
  assert.equal(node, runs[0].node);
  assert.equal(rounds, 4);
  assert.equal(samples.length, 40 * clients);
  for (const [i, s] of samples.entries()) {
    const burst = Math.floor(i / clients);
    const round = Math.floor(burst / 8) - 1;
    const pos = burst % 4;
    const side = Math.floor(burst / 4) % 2;
    const index = round < 0 ? pos : (round + [0, 1, 3, 2][pos]) % 4;
    assert.equal(s.variant, names[index]);
    assert.equal(s.label, round < 0 ? labels[side] + "-warm" : labels[(side + round) % 2]);
    assert.equal(s.phase, round < 0 ? "warmup" : "timed");
    assert.equal(s.position, pos);
    assert.equal(s.index, i);
    assert.equal(s.lane, i % clients);
    assert.equal(s.round, round);
    assert.ok(s.ok && s.status === 200 && s.outcome === "ok" && s.mode === "pooled");
    assert.ok(Object.values(durations(s)).every(n => Number.isFinite(n) && n >= 0));
    assert.ok(["hit", "miss", "sized"].includes(s.spare));
    if (paced) assert.ok(s.sentMs >= 190);
    if (s.variant === "wasmbase") assert.equal(s.spare, "sized");
    if (lines || s.variant === "jsrows") assert.notEqual(s.spare, "sized");
  }
}

if (generated) console.log("Cloud long rotates all six key orders and matches local rotating.");
const timed = runs.flatMap(run => run.samples.filter(s => s.phase === "timed"));
console.log("Timed requests, socket reuse, first flags, locations");
console.log(timed.length, timed.filter(s => s.reused).length, timed.filter(s => s.first).length,
  [...new Set(timed.map(s => s.colo))]);

// Count explicit initial BYOB backing allocations only. The hint is exact
// for these requests. The runtime can still allocate views and stream state.
console.log(axis + ", Worker, input, n, hits, misses, sized, mean fresh BYOB bytes, p50 / p95 client ms");
for (const condition of conditions) {
  const samples = runs.filter(r => matches(r, condition))
    .flatMap(r => r.samples.filter(s => s.phase === "timed"));
  for (const name of names) {
    for (const label of labels) {
      const group = samples.filter(s => s.variant === name && s.label === label);
      const counts = ["hit", "miss", "sized"].map(type => group.filter(s => s.spare === type).length);
      const fixture = inputs.find(f => f.label === label);
      const length = lines || name === "jsrows" ? fixture.json.body.length : fixture.wasm.body.length;
      const fresh = counts[1] * 4 * groupWindow + counts[2] * (length + 1);
      const times = group.map(s => s.ms);
      row(condition, name, label, group.length, ...counts, Math.round(fresh / group.length),
        rank(times).toFixed(2), rank(times, 0.95).toFixed(2));
    }
  }
}

// Two samples from the final burst of pool run A fall in the second
// starting 144 ms after the client's end time. JSONL run D has one
// observation 87 ms past its end. Generated run D has two observations
// 27 ms past its end. All three studies separate runs by over 25 s.
const skewMs = pool ? 144 : generated ? 27 : lines ? 87 : 0;
const byRun = samplesByRun(metrics, runs, skewMs).map(({ group }) => {
  const cases = [...sampleGroups(group, inputs)];
  assert.equal(cases.reduce((sum, c) => sum + c.group.length, 0), group.length);
  return cases.filter(c => labels.includes(c.label)).flatMap(c => c.group);
});
const observations = byRun.flat();
assert.ok(observations.every(r => names.includes(r.variant)));
console.log("Analytics samples, warm-ups excluded, timed samples, timed startups");
console.log(metrics.length, metrics.length - observations.length, observations.length,
  observations.filter(r => r.startupCpuTimeUs > 0).length);
console.log(axis + ", Worker, input, n, CPU mean / p50 / p95 (us), GC mean (us), GC samples, full GCs, memory p50 / p95 (MiB)");
for (const condition of conditions) {
  const samples = byRun.filter((_, i) => matches(runs[i], condition)).flat();
  for (const name of names) {
    const rows = samples.filter(r => r.variant === name);
    const cpu = sampledCpu(rows, inputs);
    assert.equal(cpu.length, 2);
    for (const { label, group } of sampleGroups(rows, inputs)) {
      const { count, meanUs, p50Us, p95Us } = cpu.find(s => s.label === label);
      const resources = sampledResources(group);
      row(condition, name, label, count, meanUs.toFixed(1), p50Us, p95Us, resources.meanGcUs.toFixed(1),
        resources.withGc, resources.fullGc, ...resources.memoryBytes.map(n => (n / 2 ** 20).toFixed(2)));
    }
  }
}

if (histogram || lines) {
  console.log(generated ? "Input, weighted mean CPU ratios vs generated for JS, ordered and SIMD Akashi"
    : lines ? "Input, weighted mean CPU ratios vs SIMD Akashi for JS, ordered and SIMD Rason"
    : "Input, weighted mean CPU ratios vs histogram for JSONL JS, compact JS and lookahead");
  for (const label of labels) {
    const means = names.map(name => sampledCpu(observations.filter(r => r.variant === name), inputs)
      .find(c => c.label === label).meanUs);
    const target = means.splice(flag === "--lines" ? 2 : 3, 1)[0];
    row(label, ...means.map(mean => (mean / target).toFixed(2)));
  }
}
if (lines) {
  console.log("Input, weighted mean CPU excluding samples with startup CPU in Worker order (us)");
  for (const label of labels) {
    row(label, ...names.map(name => sampledCpu(observations.filter(r =>
      r.variant === name && !r.startupCpuTimeUs), inputs).find(c => c.label === label)?.meanUs.toFixed(1) ?? "n/a"));
  }
}
console.log("Run, input, weighted mean CPU in Worker order (us)");
for (const [i, rows] of byRun.entries()) {
  for (const label of labels) {
    row(i + 1, label, ...names.map(name =>
      sampledCpu(rows.filter(r => r.variant === name), inputs).find(c => c.label === label)?.meanUs.toFixed(1) ?? "n/a"));
  }
}

for (const tag of directory ? [] : pool ? ["local", "repeat"] : ["local"]) {
  const { rounds, requests, cases } = load(tag);
  if (pool) console.log(tag, "last columns show median paired CPU ratio and wins against one slot");
  if (lines) console.log(tag, "last columns show median paired CPU ratio and wins against ordered");
  if (histogram) console.log(tag, "last columns show median paired CPU ratio and wins against lookahead");
  const median = values => {
    const sorted = values.toSorted((a, b) => a - b);
    return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
  };
  console.log("Local distribution, clients, Worker, median main thread CPU (us), median peak RSS (MiB), hits, requests");
  for (const { label, clients, runs } of cases) {
    for (const name of names) {
      const group = runs[name];
      assert.equal(group.length, rounds);
      if (lines) {
        for (const run of group) assert.equal(run.hits, requests / clients);
      }
      if (pool) {
        const slots = { wasmbase: 0, wasmpool: 1, pool4: 4, pool8: 8 }[name];
        const expected = Math.min(slots, clients) * requests / clients;
        for (const run of group) assert.equal(run.hits, expected);
      }
      const control = lines ? runs.ordered : runs.wasmpool;
      const ratios = flag ? group.map((r, i) => r.main_cpu_us / control[i].main_cpu_us) : [];
      row(label, clients, name, median(group.map(r => r.main_cpu_us)).toFixed(1),
        (median(group.map(r => r.peak_kib)) / 1024).toFixed(2),
        group.reduce((n, r) => n + r.hits, 0), rounds * requests,
        ...(flag ? [median(ratios).toFixed(3), ratios.filter(r => r < 1).length] : []));
    }
  }
}
