// Rotate four word counters and two report scanners over identical inputs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindBytes } from "../examples/bytes.js";
import { bindEvents } from "../examples/events/binding.js";
import { statsInputs, nestedInputs } from "./staging/stats.js";

const report = {
  cpu: cpus()[0].model, node: process.version,
  baseline: readFileSync("build/blocks/revision", "utf8").trim(),
  modules: {}, cases: [],
};

function load(name) {
  const code = readFileSync("build/" + name + ".wasm");
  const module = new WebAssembly.Module(code);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const memory = new WebAssembly.Instance(module).exports.memory;
  report.modules[name] = { bytes: code.length, linearBytes: memory.buffer.byteLength };
  return module;
}

function measure(label, input, variants, expected, score) {
  const order = Object.keys(variants);
  const samples = Object.fromEntries(order.map(key => [key, []]));
  const calls = Math.min(65536, Math.ceil(4194304 / input.length));
  for (const run of Object.values(variants)) assert.deepEqual(run(input), expected);
  for (let round = 0; round < 20; round++) {
    for (const key of order) {
      const run = variants[key];
      let checksum = 0;
      const start = process.hrtime.bigint();
      for (let i = 0; i < calls; i++) checksum += score(run(input));
      const ns = Number(process.hrtime.bigint() - start) / calls;
      assert.equal(checksum, calls * score(expected));
      if (round >= 4) samples[key].push(+ns.toFixed(2));
    }
    order.push(order.shift());
  }
  const medianNs = {};
  for (const [key, times] of Object.entries(samples)) {
    const sorted = [...times].sort((a, b) => a - b);
    medianNs[key] = +((sorted[7] + sorted[8]) / 2).toFixed(2);
  }
  report.cases.push({ label, bytes: input.length, calls, expected, medianNs, samples });
  console.log(label, input.length, medianNs);
}

function counter(module) {
  const words = bindBytes(load(module), "words::count");
  return input => {
    const { result } = words.run(input);
    return {
      lines: Number(result.getBigUint64(0, true)),
      words: Number(result.getBigUint64(8, true)),
      bytes: Number(result.getBigUint64(16, true)),
    };
  };
}

const counters = {
  scalar: counter("blocks/words"), scalarOpt: counter("blocks/scalar-opt"),
  simd: counter("blocks/simd-plain"), simdOpt: counter("words"),
};
for (const length of [15, 64, 127, 1024, 16384, 32728]) {
  const text = "one two\tthree\n".repeat(Math.ceil(length / 14)).slice(0, length);
  const expected = { lines: text.split("\n").length - 1, words: text.trim().split(/\s+/).length, bytes: length };
  measure("words", Buffer.from(text), counters, expected, x => x.lines + x.words + x.bytes);
}

const scanners = {
  before: bindEvents(load("blocks/reports")).schema("latency").aggregate,
  after: bindEvents(load("reports")).schema("latency").aggregate,
};
const score = x => x.records + x.matched + x.count + x.sum + x.min + x.max;
for (const { label, body, expected } of [statsInputs[0], nestedInputs[0]]) {
  measure(label, Buffer.from(body), scanners, JSON.parse(expected), score);
  measure(label + " unpadded", Buffer.from(body.replaceAll(/ +\n/g, "\n")), scanners, JSON.parse(expected), score);
}
measure("short rows", Buffer.from('{"ok":true}\n'.repeat(1200)), scanners,
  { records: 1200, matched: 0, count: 0, sum: 0, min: null, max: null }, score);
writeFileSync("build/blocks.json", JSON.stringify(report, null, 2) + "\n");
