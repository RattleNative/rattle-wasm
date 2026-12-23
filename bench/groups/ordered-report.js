// Display paired CPU changes and sampled per-layout results without
// assigning individual Analytics rows to particular HTTP requests.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { orderedInputs } from "./ordered-inputs.js";
import { layouts } from "./ordered-cases.js";
import { sampledCpu, samplesByRun } from "../staging/sampled.js";

const read = name => JSON.parse(readFileSync(new URL("../results/group-ordered-" + name + ".json", import.meta.url)));
const median = numbers => {
  const sorted = numbers.toSorted((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
};
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
const change = (a, b) => (100 * (b / a - 1)).toFixed(1) + "%";

function compare(size, layout, pairs) {
  const a = median(pairs.map(p => p[0]));
  const b = median(pairs.map(p => p[1]));
  const delta = median(pairs.map(([x, y]) => y - x));
  row(size, layout, a.toFixed(2), b.toFixed(2), change(a, b), delta.toFixed(2),
    pairs.filter(([x, y]) => y < x).length + " / " + pairs.length);
}

for (const { layout, runs } of read("kernel").samples) compare("resident", layout, runs);
console.log();
const trials = ["one", "two", "three"].map(tag => read("http-" + tag));
for (const { kib } of trials[0].cases) {
  for (const layout of layouts) {
    const pairs = trials.flatMap(t => {
      const { runs } = t.cases.find(c => c.kib === kib);
      const a = runs[layout + "-standard"];
      const b = runs[layout + "-ordered"];
      assert.equal(a.length, t.rounds);
      assert.equal(b.length, t.rounds);
      return a.map((s, i) => [s.main_cpu_us, b[i].main_cpu_us]);
    });
    compare(kib, layout, pairs);
  }
}

console.log();
const fixtures = orderedInputs();
const runs = ["a4", "b8", "c8", "d4"].map(read);
const metrics = read("metrics");
function cpu(rows) {
  const result = sampledCpu(rows, fixtures);
  assert.equal(result.length, fixtures.length);
  assert.equal(result.reduce((n, r) => n + r.count, 0), rows.length);
  return Object.fromEntries(result.map(r => [r.label, r]));
}
const all = cpu(metrics);
const warm = cpu(metrics.filter(r => !r.startupCpuTimeUs));
// Two timestamps were 81 ms past the recorded end of the second run.
const split = samplesByRun(metrics, runs, 81).map(r => cpu(r.group.filter(s => !s.startupCpuTimeUs)));
for (const layout of layouts) {
  const a = layout + "-standard", b = layout + "-ordered";
  const pair = (source, key) => [a, b].map(k => source[k][key]).join(" / ");
  const means = source => [a, b].map(k => source[k].meanUs.toFixed(1)).join(" / ");
  row(layout, pair(all, "count"), means(all), pair(warm, "count"), means(warm),
    change(warm[a].meanUs, warm[b].meanUs), pair(warm, "p50Us"), pair(warm, "p95Us"),
    split.filter(r => r[b].meanUs < r[a].meanUs).length + " / 4");
}
console.log();
for (const clients of [4, 8]) {
  const timed = runs.filter(r => r.clients === clients).flatMap(r => r.samples.filter(s => s.phase === "timed"));
  for (const layout of layouts) {
    const columns = ["standard", "ordered"].map(name => {
      const rows = timed.filter(s => s.label === layout + "-" + name);
      assert.equal(rows.length, 12 * clients);
      assert.ok(rows.every(r => r.ok && r.outcome === "ok"));
      const ms = rows.map(r => r.ms).sort((a, b) => a - b);
      return [0.5, 0.95].map(p => ms[Math.ceil(p * ms.length) - 1].toFixed(1)).join(" / ");
    });
    row(clients, layout, ...columns);
  }
}
