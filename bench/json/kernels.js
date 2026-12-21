import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindJson } from "../../examples/json/binding.js";
import { cases } from "./cases.js";
import { js } from "./validate.js";

const code = readFileSync("build/json.wasm");
const control = readFileSync("build/json-reference.wasm");
const reference = bindJson(new WebAssembly.Module(control));
const wasm = bindJson(new WebAssembly.Module(code));
assert.equal(wasm.capacity, js.capacity);
assert.equal(reference.capacity, js.capacity);
const report = { cpu: cpus()[0].model, node: process.version, wasmBytes: code.length, referenceBytes: control.length, cases: [] };
for (const { label, path, body, expected } of cases) {
  const bytes = new TextEncoder().encode(body);
  const batch = path === "/batch";
  const runs = [js, reference, wasm].map(kernel => {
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
  const samples = runs.map(() => []);
  for (let i = 0; i < 15; i++) {
    const sums = [];
    for (let j = 0; j < runs.length; j++) {
      const index = (i + j) % runs.length;
      const run = runs[index];
      let sum = 0;
      const start = performance.now();
      for (let n = 0; n < count; n++) sum += run();
      const ns = (performance.now() - start) * 1e6 / count;
      if (i >= 3) samples[index].push(+ns.toFixed(2));
      sums.push(sum);
    }
    for (const sum of sums) assert.equal(sum, sums[0]);
  }
  const [jsNs, referenceNs, wasmNs] = samples.map(values => {
    const sorted = [...values].sort((a, b) => a - b);
    return +((sorted[5] + sorted[6]) / 2).toFixed(2);
  });
  console.log(label, bytes.length, jsNs, referenceNs, wasmNs, (referenceNs / wasmNs).toFixed(2), (jsNs / wasmNs).toFixed(2));
  report.cases.push({ label, bytes: bytes.length, count, jsNs, referenceNs, wasmNs, samples });
}
writeFileSync("build/json-kernels.json", JSON.stringify(report, null, 2) + "\n");
