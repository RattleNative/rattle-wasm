import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindEvents } from "../../examples/events/binding.js";
import { inputs } from "../staging/client.js";
import { cases } from "./cases.js";
import { js } from "./js.js";

const generic = readFileSync("build/events-generic.wasm");
const specialized = readFileSync("build/events.wasm");
const module = new WebAssembly.Module(specialized);
const kernels = { js, generic: bindEvents(new WebAssembly.Module(generic)), specialized: bindEvents(module) };
const { memory } = new WebAssembly.Instance(module).exports;
const input = new Uint8Array(memory.buffer, memory.buffer.byteLength - kernels.specialized.capacity);
const report = {
  cpu: cpus()[0].model, node: process.version,
  genericBytes: generic.length, specializedBytes: specialized.length, cases: [],
};

function repeat(label, row) {
  const text = row + "\n";
  return { label, body: text.repeat(Math.floor(16384 / Buffer.byteLength(text))) };
}

const workloads = [
  ...cases.filter(c => c.path === "/events"), inputs.find(c => c.label === "16KiB"),
  repeat("reversed", '{"value":12345,"ok":true}'),
  repeat("spaced", ' { "ok": true, "value": 42 } '),
  repeat("escaped key", '{"o\\u006b":true,"value":42}'),
  repeat("nested matches", '{"ok":true,"value":9,"data":[1,2,3]}'),
  repeat("long string", JSON.stringify({ ok: true, value: 7, note: "a".repeat(1024) })),
];

function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return +((sorted[5] + sorted[6]) / 2).toFixed(2);
}

for (const { label, body } of workloads) {
  const bytes = new TextEncoder().encode(body);
  const expected = kernels.generic.aggregate(bytes);
  const jobs = Object.entries(kernels).map(([name, kernel]) => {
    assert.deepEqual(kernel.aggregate(bytes), expected, label);
    return { name, count: 256, run() {
      const { records, matched, sum } = kernel.aggregate(bytes);
      return records + matched + sum;
    } };
  });
  // Isolate the same JS-to-linear-memory copy included in both Wasm timings.
  jobs.push({ name: "copy", count: 8192, run() {
    input.set(bytes);
    return input[bytes.length - 1];
  } });
  const samples = Object.fromEntries(jobs.map(j => [j.name, []]));
  for (let round = 0; round < 16; round++) {
    for (const { name, count, run } of jobs) {
      let total = 0;
      const start = performance.now();
      for (let i = 0; i < count; i++) total += run();
      const ns = (performance.now() - start) * 1e6 / count;
      const value = name === "copy" ? bytes.at(-1) : expected.records + expected.matched + expected.sum;
      assert.equal(total, value * count);
      if (round >= 4) samples[name].push(+ns.toFixed(2));
    }
    jobs.push(jobs.shift());
  }
  assert.deepEqual(input.subarray(0, bytes.length), bytes);
  const ns = Object.fromEntries(Object.entries(samples).map(([key, group]) => [key, median(group)]));
  console.log(label, ns, "vs generic", (ns.generic / ns.specialized).toFixed(2), "vs JS", (ns.js / ns.specialized).toFixed(2));
  report.cases.push({ label, bytes: bytes.length, ns, samples });
}
writeFileSync("build/schema-kernels.json", JSON.stringify(report, null, 2) + "\n");
