import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindEvents } from "../../examples/events/binding.js";
import { cases } from "./cases.js";
import { js } from "./js.js";

const code = readFileSync("build/events.wasm");
const wasm = bindEvents(new WebAssembly.Module(code));
assert.equal(wasm.capacity, js.capacity);
const report = { cpu: cpus()[0].model, node: process.version, wasmBytes: code.length, cases: [] };
for (const { label, body, path, expected, status } of cases) {
  const bytes = new TextEncoder().encode(body);
  assert.ok(bytes.length <= wasm.capacity);
  const jobs = [js, wasm].map(kernel => {
    if (path === "/events") {
      assert.deepEqual(kernel.aggregate(bytes), JSON.parse(expected));
      return () => {
        const { records, matched, sum } = kernel.aggregate(bytes);
        return records + matched + sum;
      };
    }
    const key = new URL(path, "https://example.org").searchParams.get("key");
    const result = kernel.field(bytes, key);
    assert.equal(result.status, status);
    assert.deepEqual(Buffer.from(result.body ?? ""), Buffer.from(expected));
    return () => {
      const result = kernel.field(bytes, key);
      return result.status + (result.body?.length ?? 0);
    };
  });
  const count = bytes.length < 100 ? 10000 : 256;
  const samples = [[], []];
  for (let i = 0; i < 14; ++i) {
    const totals = [];
    for (const index of [i % 2, 1 - i % 2]) {
      const run = jobs[index];
      let total = 0;
      const start = performance.now();
      for (let j = 0; j < count; j++) total += run();
      const ns = (performance.now() - start) * 1e6 / count;
      if (i >= 2) samples[index].push(+ns.toFixed(2));
      totals.push(total);
    }
    assert.equal(totals[0], totals[1]);
  }
  const [jsNs, wasmNs] = samples.map(group => {
    const values = [...group].sort((a, b) => a - b);
    return +((values[5] + values[6]) / 2).toFixed(2);
  });
  console.log(label, bytes.length, jsNs, wasmNs, (jsNs / wasmNs).toFixed(2));
  report.cases.push({ label, bytes: bytes.length, count, jsNs, wasmNs, samples });
}
writeFileSync("build/events-kernels.json", JSON.stringify(report, null, 2) + "\n");
