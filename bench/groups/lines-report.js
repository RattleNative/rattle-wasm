import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lineInputs } from "./line-inputs.js";

const generated = process.argv.includes("--generated");
const study = generated ? "generated" : "lines";
const file = process.argv.slice(2).find(arg => arg !== "--generated")
  ?? new URL("../results/group-" + study + "-kernel.json", import.meta.url);
const { names, rounds, records, iterations, cases } = JSON.parse(readFileSync(file));
assert.deepEqual(names, ["ordered", "simdrows", generated ? "generated" : "rasonrows"]);
assert.ok(rounds > 0 && rounds % 6 === 0);
const fixtures = lineInputs(records, generated);
assert.deepEqual(cases.map(c => c.label), fixtures.map(f => f.label));
function median(values) {
  values.sort((a, b) => a - b);
  return (values[rounds / 2 - 1] + values[rounds / 2]) / 2;
}
console.log("Input, bytes, ns per record for ordered, SIMD Akashi, " +
  (generated ? "generated" : "SIMD Rason") + ", paired speedups and wins vs ordered");
for (const [index, { label, bytes, samples }] of cases.entries()) {
  assert.equal(fixtures[index].json.body.length, bytes);
  assert.equal(samples.length, rounds);
  assert.ok(samples.every(s => s.length === 3 && s.every(n => Number.isFinite(n) && n > 0)));
  const costs = names.map((_, i) => (median(samples.map(s => s[i])) * 1000 / records / iterations).toFixed(2));
  const paired = [1, 2].flatMap(i => {
    const ratios = samples.map(s => s[0] / s[i]);
    return [median(ratios).toFixed(2), ratios.filter(n => n > 1).length + "/" + rounds];
  });
  console.log("| " + [label, bytes, ...costs, ...paired].join(" | ") + " |");
}
