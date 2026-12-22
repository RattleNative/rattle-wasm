// Measure complete bindings alongside the cost of a copy and an empty export.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindBytes } from "../examples/bytes.js";
import { bindReport } from "../examples/events/binding.js";
import { stats } from "./events/stats.js";
import { count } from "./bytes/count.js";
import { inputs } from "./scan-inputs.js";

const numeric = process.argv.includes("--numeric");
const report = {
  baseline: readFileSync("build/scan/revision", "utf8").trim(),
  cpu: cpus()[0].model, node: process.version, modules: {}, cases: [],
};

function kernel(file, words) {
  const bytes = readFileSync("build/" + file + ".wasm");
  const module = new WebAssembly.Module(bytes);
  const api = new WebAssembly.Instance(module).exports;
  assert.equal(api.memory.buffer.byteLength, 65536);
  report.modules[file] = bytes.length;
  if (!words) return { api, run: bindReport(module, "latency").aggregate };
  const counter = bindBytes(module, "words::count");
  return { api, run(input) {
    const { result } = counter.run(input);
    return { lines: result.getUint32(0, true), words: result.getUint32(8, true), bytes: result.getUint32(16, true) };
  } };
}

function measure(label, body, words) {
  const input = new TextEncoder().encode(body);
  const prior = kernel(words ? "scan/words" : "latency-prior", words);
  const { api, run } = kernel(words ? "words" : "latency-hybrid", words);
  const js = words ? count : stats.aggregate;
  const expected = js(input);
  assert.deepEqual(prior.run(input), expected);
  assert.deepEqual(run(input), expected);

  // Preload a separate instance so the resident and empty cases can share
  // a slice descriptor without changing the complete bindings.
  const base = api.__input_base.value;
  const view = new DataView(api.memory.buffer, base);
  const dest = new Uint8Array(api.memory.buffer, base + (words ? 40 : 312), input.length);
  const offset = words ? 0 : 56;
  const call = api[words ? "words::count" : "akashi::latency::aggregate"];
  dest.set(input);
  view.setBigUint64(24, BigInt(dest.byteOffset), true);
  const resident = () => {
    call(base + offset, base + 24);
    const total = view.getUint32(offset, true) + view.getUint32(offset + 8, true)
      + Number(view.getBigUint64(offset + 16, true));
    return words ? total : total + view.getUint32(offset + 24, true) + view.getUint32(offset + 32, true);
  };
  const score = words ? r => r.words + r.lines + r.bytes : r => r.records + r.matched + r.sum + r.min + r.max;
  const jobs = [
    ["empty", resident, 0, 32768],
    ["copy", () => { dest.set(input); return dest.at(-1); }, input.at(-1), 16384],
    ["resident", resident, score(expected), 256],
    ["prior", () => score(prior.run(input)), score(expected), 256],
    ["current", () => score(run(input)), score(expected), 256],
    ["js", () => score(js(input)), score(expected), 128],
  ];
  const samples = Object.fromEntries(jobs.map(([name]) => [name, []]));
  for (let round = 0; round < 24; round++) {
    for (const [name, job, check, calls] of jobs) {
      view.setUint32(32, name === "empty" ? 0 : input.length, true);
      let total = 0;
      const start = process.hrtime.bigint();
      for (let i = 0; i < calls; i++) total += job();
      const ns = Number(process.hrtime.bigint() - start) / calls;
      assert.equal(total, check * calls);
      if (round >= 6) samples[name].push(+ns.toFixed(2));
    }
    jobs.push(jobs.shift());
  }
  assert.deepEqual(dest, input);
  const medians = {};
  for (const [name, values] of Object.entries(samples)) {
    const sorted = values.toSorted((a, b) => a - b);
    medians[name] = +((sorted[8] + sorted[9]) / 2).toFixed(2);
  }
  console.log(label, input.length, medians);
  report.cases.push({ label, bytes: input.length, expected, medians, samples });
}

for (const { label, body, words } of inputs(numeric)) measure(label, body, words);
writeFileSync(numeric ? "build/numeric.json" : "build/scan-stream.json", JSON.stringify(report, null, 2) + "\n");
