// Recompute the local process and deployed isolate tables independently.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { selectInputs } from "../staging/stats.js";
import { selectedVariants } from "../staging/variants.js";
import { sampleGroups, sampledCpu, sampledResources, samplesByRun } from "../staging/sampled.js";

const read = name => JSON.parse(readFileSync(new URL("../results/group-isolated-" + name + ".json", import.meta.url)));
const flags = ["--group-isolated"];
const names = selectedVariants(flags);
const inputs = selectInputs(flags);
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
const pair = values => values.join(" / ");
const mib = bytes => (bytes / 2 ** 20).toFixed(3);
const byName = (rows, name) => rows.filter(r => r.variant === name);
const median = values => {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor(sorted.length / 2)] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
};

const local = read("local");
for (const name of names) {
  const get = field => median(local.runs.map(r => r[name][field]));
  row(name, local.runs.length, ...["ready_us", "first_us"].map(k => (get(k) / 1000).toFixed(2)),
    ...["initial_kib", "final_kib", "peak_kib"].map(k => mib(get(k) * 1024)));
}

const runs = ["a4", "b8", "c8", "d4"].map(read);
const metrics = read("metrics");
const requests = runs.flatMap(r => r.samples);
assert.ok(requests.every(s => names.includes(s.variant) && s.ok && s.status === 200 && s.outcome === "ok"));
assert.ok(metrics.every(s => names.includes(s.variant)));
const windows = samplesByRun(metrics, runs);
const warm = rows => rows.filter(r => r.startupCpuTimeUs === 0);
console.log();
for (const name of names) {
  const rows = byName(metrics, name);
  const summary = sampledResources(rows);
  const calls = byName(requests, name);
  assert.equal([...sampleGroups(rows, inputs)].flatMap(g => g.group).length, rows.length);
  row(name, calls.length, calls.filter(s => s.first).length, rows.length, summary.starts,
    summary.startupUs ? pair(summary.startupUs) : "–", pair(summary.wasmBytes), pair(summary.memoryBytes.map(mib)),
    summary.withGc, summary.fullGc, summary.meanGcUs.toFixed(1), pair(summary.gcUs));
}
console.log();
function cpu(rows, name, input) {
  return sampledCpu(warm(byName(rows, name)), [input])[0];
}
for (const input of inputs) {
  const [js, wasm] = names.map(name => cpu(metrics, name, input));
  const trials = windows.map(w => names.map(name => cpu(w.group, name, input))).filter(t => t.every(Boolean));
  const wins = trials.filter(([a, b]) => b.meanUs < a.meanUs).length;
  row(input.label, pair([js.count, wasm.count]), js.meanUs.toFixed(1), wasm.meanUs.toFixed(1),
    (js.meanUs / wasm.meanUs).toFixed(2) + "×", wins + "/" + trials.length,
    pair([js.p50Us, js.p95Us]), pair([wasm.p50Us, wasm.p95Us]));
}
console.log();
for (const input of inputs) {
  for (const name of names) {
    const [{ group }] = sampleGroups(warm(byName(metrics, name)), [input]);
    const s = sampledResources(group);
    row(input.label, name, s.count, pair(s.memoryBytes.map(mib)), s.withGc, s.fullGc, s.meanGcUs.toFixed(1));
  }
}
console.log();
for (const [i, { group }] of windows.entries()) {
  const values = names.map(name => {
    const s = sampledResources(byName(group, name));
    return pair(s.memoryBytes.map(mib));
  });
  row(i + 1, runs[i].clients, ...values);
}
console.log();
for (const clients of [4, 8]) {
  const timed = runs.filter(r => r.clients === clients).flatMap(r => r.samples.filter(s => s.phase === "timed"));
  for (const { label } of inputs) {
    const timings = names.map(name => {
      const matched = byName(timed, name).filter(s => s.label === label);
      assert.equal(matched.length, 8 * clients);
      return ["ms", "wall"].map(key => {
        const times = matched.map(s => s[key]).sort((a, b) => a - b);
        return pair([0.5, 0.95].map(p => times[Math.ceil(p * times.length) - 1].toFixed(key === "ms" ? 1 : 0)));
      });
    });
    row(clients, label, ...timings.flat());
  }
}
