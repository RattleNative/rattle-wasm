import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const file = process.argv[2] ?? new URL("../results/group-histogram-kernel.json", import.meta.url);
const { names, rounds, cases } = JSON.parse(readFileSync(file));
assert.deepEqual(names, ["lookahead", "histogram", "lookaheadCopy", "histogramCopy"]);
function median(ns) {
  ns.sort((a, b) => a - b);
  return (ns[ns.length / 2 - 1] + ns[ns.length / 2]) / 2;
}
console.log("Input, records, bytes, ns per record in method order, paired speedup with copy, wins, isolated copy in ns per window");
for (const { label, records, bytes, iterations, samples, copies, copyUs } of cases) {
  assert.ok(rounds > 0 && rounds % 4 === 0 && samples.length === rounds);
  assert.ok(samples.every(s => s.length === 4 && s.every(n => Number.isFinite(n) && n > 0)));
  const cost = names.map((_, i) => (median(samples.map(s => s[i])) * 1000 / iterations / records).toFixed(3));
  const ratios = samples.map(s => s[2] / s[3]);
  assert.ok(copyUs.length === rounds && copyUs.every(n => n > 0));
  const copy = median(copyUs) * 1000 / copies;
  console.log("| " + [label, records, bytes, ...cost, median(ratios).toFixed(2),
    ratios.filter(n => n > 1).length + "/" + rounds, copy.toFixed(1)].join(" | ") + " |");
}
