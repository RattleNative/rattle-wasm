// Compare synchronous loops and full requests separately. Within-round
// ratios reduce sensitivity to speed changes between fresh processes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { implementations, prefixSizes } from "./prefix-inputs.js";

const read = name => JSON.parse(readFileSync(new URL("../results/group-prefix-" + name + ".json", import.meta.url)));
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
const percent = ratio => (100 * (ratio - 1)).toFixed(1) + "%";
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
