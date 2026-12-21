import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindJson } from "../../examples/json/binding.js";
import { cases } from "./cases.js";
import { js } from "./validate.js";

const code = readFileSync("build/json.wasm");
const wasm = bindJson(new WebAssembly.Module(code));
assert.equal(wasm.capacity, js.capacity);
const report = { cpu: cpus()[0].model, node: process.version, wasmBytes: code.length, cases: [] };
for (const { label, path, body, expected } of cases) {
  const bytes = new TextEncoder().encode(body);
  const batch = path === "/batch";
  const runs = [js, wasm].map(kernel => {
    if (batch) {
      assert.deepEqual(kernel.summarize(bytes), JSON.parse(expected));
      return () => {
        const x = kernel.summarize(bytes);
        return x.records + x.valid + x.firstInvalid;
      };
    }
    assert.equal(kernel.valid(bytes), expected === "valid");
    return () => Number(kernel.valid(bytes));
  });
  const count = bytes.length < 100 ? 20000 : 256;
  const samples = [[], []];
  for (let i = 0; i < 14; i++) {
    const sums = [];
    for (const index of [i % 2, 1 - i % 2]) {
      const run = runs[index];
      let sum = 0;
      const start = performance.now();
      for (let n = 0; n < count; n++) sum += run();
      const ns = (performance.now() - start) * 1e6 / count;
      if (i >= 2) samples[index].push(+ns.toFixed(2));
      sums.push(sum);
    }
    assert.equal(sums[0], sums[1]);
  }
  const [jsNs, wasmNs] = samples.map(values => {
    const sorted = [...values].sort((a, b) => a - b);
    return +((sorted[5] + sorted[6]) / 2).toFixed(2);
  });
  console.log(label, bytes.length, jsNs, wasmNs, (jsNs / wasmNs).toFixed(2));
  report.cases.push({ label, bytes: bytes.length, count, jsNs, wasmNs, samples });
}
writeFileSync("build/json-kernels.json", JSON.stringify(report, null, 2) + "\n");
