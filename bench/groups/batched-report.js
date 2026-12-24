// Report within-round ratios so variation between processes has less
// influence on the comparison. Keep absolute medians in the original unit.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { layouts, names } from "./batched-cases.js";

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
