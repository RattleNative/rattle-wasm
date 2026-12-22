// Compare precompiled module instantiation and synchronous calls. No Fetch,
// routing, or stream awaits are included in the kernel measurements.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindBytes, bindByteExports } from "../examples/bytes.js";
import { bindReport, bindSharedReport } from "../examples/events/binding.js";
import { selectInputs } from "./staging/stats.js";

const report = { cpu: cpus()[0].model, node: process.version, modules: {}, cases: [] };
function load(file) {
  const bytes = readFileSync("build/" + file + ".wasm");
  const module = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  report.modules[file] = bytes.length;
  return module;
}
const split = ["latency-hybrid", "words", "rgba"].map(load);
const fused = load("fused-hybrid");
const variants = ["split", "fused"];

function measure(label, calls, tasks, expected) {
  const samples = { split: [], fused: [] };
  for (let i = 0; i < 26; i++) {
    for (const name of variants) {
      if (label === "instantiate") global.gc();
      const task = tasks[name];
      let total = 0;
      const start = process.hrtime.bigint();
      for (let j = 0; j < calls; j++) total += task();
      const ns = Number(process.hrtime.bigint() - start) / calls;
      assert.equal(total, expected[name] * calls);
      if (i >= 6) samples[name].push(+ns.toFixed(2));
    }
    variants.reverse();
  }
  const medians = {};
  for (const name of variants) {
    const sorted = samples[name].toSorted((a, b) => a - b);
    medians[name] = +((sorted[9] + sorted[10]) / 2).toFixed(2);
  }
  report.cases.push({ label, calls, medians, samples });
  console.log(label, medians);
}

function instantiate(module) {
  return new WebAssembly.Instance(module).exports.memory.buffer.byteLength;
}
measure("instantiate", 32, {
  split: () => instantiate(split[0]) + instantiate(split[1]) + instantiate(split[2]),
  fused: () => instantiate(fused),
}, { split: 3 * 65536, fused: 65536 });

const api = new WebAssembly.Instance(fused).exports;
const bytes = bindByteExports(api);
const kernels = {
  split: [bindReport(split[0], "latency"), bindBytes(split[1], "words::count"), bindBytes(split[2], "rgba::summary")],
  fused: [bindSharedReport(api, "latency"), bytes("akashi::words::count"), bytes("akashi::rgba::summary")],
};
const small = selectInputs(["--fusion"]).filter(f => f.label.endsWith("16KiB"));
for (const size of [0, 64, 16384]) {
  const [json, text, rgba] = small.map(f => Buffer.from(f.body).subarray(0, size));
  const tasks = {};
  // Every iteration switches from a report to a word count and a pixel
  // reduction. Read all results before the next call reuses the shared view.
  for (const name of variants) {
    const [latency, counter, image] = kernels[name];
    tasks[name] = () => {
      const r = latency.aggregate(json);
      const w = counter.run(text).result;
      const words = w.getUint32(0, true) + w.getUint32(8, true) + w.getUint32(16, true);
      const p = image.run(rgba).result;
      const pixels = p.getUint32(0, true) + p.getUint32(8, true) + p.getUint32(16, true);
      return r.records + r.matched + r.sum + r.min + r.max + words + pixels;
    };
  }
  const expected = tasks.split();
  assert.equal(tasks.fused(), expected);
  measure("three calls " + size + " B each", size === 16384 ? 512 : 32768, tasks,
    { split: expected, fused: expected });
}
writeFileSync("build/fusion-calls.json", JSON.stringify(report, null, 2) + "\n");
