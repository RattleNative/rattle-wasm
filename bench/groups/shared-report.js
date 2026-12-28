import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sampleGroups, sampledCpu, sampledResources, samplesByRun } from "../staging/sampled.js";
import { arms, layouts, calls, copies, cell } from "./shared-cases.js";
import { sharedInputs } from "./shared-inputs.js";
import { durations } from "./upload-stats.js";
import { effects, median, validateShared, blockGaps } from "./shared-stats.js";

const dir = process.argv.slice(2).find(arg => arg !== "--kernel");
const load = tag => JSON.parse(readFileSync(dir ? join(dir, tag + ".json")
  : new URL("../results/group-shared-" + tag + ".json", import.meta.url)));
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
const rounded = ns => ns.map(n => n.toFixed(2));
const inputs = sharedInputs();
const kernel = load("kernel");
assert.deepEqual(kernel.names, arms.slice(4));
assert.deepEqual([kernel.copies, kernel.calls, kernel.rounds, kernel.iterations], [copies, calls, 24, 128]);
assert.deepEqual(kernel.cases.map(c => c.layout), layouts);
console.log("Local input, base, copy, call, both, marginal copies, marginal calls, interaction (us per body)");
for (const { layout, windows, bytes, samples } of kernel.cases) {
  assert.equal(windows, 26);
  assert.equal(bytes, inputs[0].body.length);
  assert.equal(samples.length, kernel.rounds);
  assert.ok(samples.every(s => s.length === 4 && s.every(n => n > 0 && Number.isFinite(n))));
  const data = samples.map(s => [...s, ...effects(s)].map(n => n / kernel.iterations));
  row(layout, ...rounded(data[0].map((_, i) => median(data.map(r => r[i])))));
}
if (process.argv.includes("--kernel")) process.exit(0);

const runs = ["a4", "b8", "c8", "d4"].map(load);
assert.deepEqual(runs.map(r => r.clients), [4, 8, 8, 4]);
const bursts = runs.flatMap(validateShared);
const timed = bursts.flatMap(b => b.samples);
const metrics = load("metrics");
const byRun = samplesByRun(metrics, runs, 0);
const groups = [...sampleGroups(metrics, inputs)];
assert.equal(groups.length, inputs.length);
for (const { group } of byRun) {
  const cases = [...sampleGroups(group, inputs)];
  assert.equal(cases.reduce((n, c) => n + c.group.length, 0), group.length);
  assert.ok(group.every(s => s.variant === "shared" && s.wasmMemoryBytes === 65536));
}
const warm = groups.filter(c => inputs[Number(c.label)].warm).reduce((n, c) => n + c.group.length, 0);
console.log("Timed, reused sockets, first flags, locations, Analytics, warm-up, timed");
console.log(timed.length, timed.filter(s => s.reused).length, timed.filter(s => s.first).length,
  [...new Set(timed.map(s => s.colo))], metrics.length, warm, metrics.length - warm);

const resources = sampledResources(groups.filter(c => !inputs[Number(c.label)].warm).flatMap(c => c.group));
console.log("Shared isolate memory p50/p95 (MiB), timed startups, read spare hits");
row(...rounded(resources.memoryBytes.map(n => n / 2 ** 20)), resources.starts, timed.filter(s => s.spare === "hit").length);
const requests = timed.filter(s => s.cell % arms.length < 4).map(durations);
console.log("Implementation requests, median write share (%), median wait, drain and total (ms)");
row(requests.length, ...rounded([median(requests.map(s => 100 * s.write / s.total)),
  ...["wait", "drain", "total"].map(key => median(requests.map(s => s[key])))]));
const cpu = rows => new Map(sampledCpu(rows, inputs).map(r => [Number(r.label), r]));
const all = cpu(metrics);
console.log("Layout, arm, samples, CPU mean/p50/p95 (us), GC mean (us), starts, memory p50/p95 (MiB), hits, n, client p50 write/wait/total and p95 total (ms)");
for (const [code, { warm, layout, arm }] of inputs.entries()) {
  if (warm) continue;
  const samples = timed.filter(s => s.cell === code);
  const { count, meanUs, p50Us, p95Us } = all.get(code);
  const resources = sampledResources(groups[code].group);
  const values = samples.map(durations);
  const p95 = values.map(t => t.total).sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
  row(layout, arm, count, meanUs.toFixed(1), p50Us, p95Us, resources.meanGcUs.toFixed(1), resources.starts,
    ...rounded(resources.memoryBytes.map(n => n / 2 ** 20)), samples.filter(s => s.spare === "hit").length,
    samples.length, ...rounded(["write", "wait", "total"].map(key => median(values.map(t => t[key])))), p95.toFixed(2));
}

console.log("Paired generated minus control, layout, control, clients, bursts, write/wait/total median differences (ms), total wins, block median, winning blocks");
for (const layout of layouts) {
  for (const arm of arms.slice(0, 3)) {
    const control = cell(arm, layout, false);
    for (const clients of [4, 8, "all"]) {
      const pairs = bursts.filter(b => b.group === (control & ~3) && (clients === "all" || b.samples.length === clients));
      const gaps = ["write", "wait", "total"].map(key => pairs.map(({ samples }) => {
        const cost = id => median(samples.filter(s => s.cell === id).map(s => durations(s)[key]));
        return cost(cell("generated", layout, false)) - cost(control);
      }));
      const blocks = blockGaps(gaps[2]);
      row(layout, arm, clients, pairs.length, ...rounded(gaps.map(median)), gaps[2].filter(n => n < 0).length,
        median(blocks).toFixed(2), blocks.filter(n => n < 0).length + "/" + blocks.length);
    }
  }
}
console.log("Run, layout, mean CPU by arm, copies, calls, interaction (us), JS / generated");
for (const [index, { group }] of [...byRun, { group: metrics }].entries()) {
  const means = cpu(group);
  for (const layout of layouts) {
    const costs = arms.map(arm => means.get(cell(arm, layout, false)).meanUs);
    row(index === 4 ? "all" : index + 1, layout, ...rounded([...costs, ...effects(costs.slice(4)), costs[0] / costs[3]]));
  }
}
