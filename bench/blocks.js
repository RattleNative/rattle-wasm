// Rotate the selected Wasm kernels over identical inputs.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindBytes } from "../examples/bytes.js";
import { bindEvents, bindReport } from "../examples/events/binding.js";
import { statsInputs, nestedInputs } from "./staging/stats.js";

const hybrid = process.argv.includes("--hybrid");
const mixed = hybrid || process.argv.includes("--mixed");
const rason = mixed || process.argv.includes("--rason");
const parsers = rason || process.argv.includes("--parsers");
const warmup = parsers ? 6 : 4;
const rounds = parsers ? 18 : 16;
const report = {
  cpu: cpus()[0].model, node: process.version,
  baseline: readFileSync(hybrid ? "build/rason-mixed.revision" : parsers ? "build/rason.revision" : "build/blocks/revision", "utf8").trim(),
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
  for (let round = 0; round < warmup + rounds; round++) {
    for (const key of order) {
      const run = variants[key];
      let checksum = 0;
      const start = process.hrtime.bigint();
      for (let i = 0; i < calls; i++) checksum += score(run(input));
      const ns = Number(process.hrtime.bigint() - start) / calls;
      assert.equal(checksum, calls * score(expected));
      if (round >= warmup) samples[key].push(+ns.toFixed(2));
    }
    order.push(order.shift());
  }
  const medianNs = {};
  for (const [key, times] of Object.entries(samples)) {
    const sorted = [...times].sort((a, b) => a - b);
    medianNs[key] = +((sorted[rounds / 2 - 1] + sorted[rounds / 2]) / 2).toFixed(2);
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

if (!parsers) {
  const counters = {
    scalar: counter("blocks/words"), scalarOpt: counter("blocks/scalar-opt"),
    simd: counter("blocks/simd-plain"), simdOpt: counter("words"),
  };
  for (const length of [15, 64, 127, 1024, 16384, 32728]) {
    const text = "one two\tthree\n".repeat(Math.ceil(length / 14)).slice(0, length);
    const expected = { lines: text.split("\n").length - 1, words: text.trim().split(/\s+/).length, bytes: length };
    measure("words", Buffer.from(text), counters, expected, x => x.lines + x.words + x.bytes);
  }
}

const scanners = hybrid ? {
  specialized: bindReport(load("latency"), "latency").aggregate,
  hybrid: bindReport(load("latency-hybrid"), "latency").aggregate,
  mixed: bindReport(load("rason-mixed"), "latency", "rason").aggregate,
} : parsers ? {
  specialized: bindReport(load("latency"), "latency").aggregate,
  generic: bindReport(load("latency-generic"), "latency").aggregate,
  direct: bindReport(load("rason"), "latency", "rason").aggregate,
} : {
  before: bindEvents(load("blocks/reports")).schema("latency").aggregate,
  after: bindEvents(load("reports")).schema("latency").aggregate,
};
if (rason && !hybrid) {
  for (const mode of mixed ? ["both", "small", "mixed"] : ["cache", "numbers", "both"]) {
    scanners[mode] = bindReport(load("rason-" + mode), "latency", "rason").aggregate;
  }
}
const score = x => x.records + x.matched + x.count + x.sum + x.min + x.max;
for (const { label, body, expected } of [statsInputs[0], nestedInputs[0]]) {
  measure(label, Buffer.from(body), scanners, JSON.parse(expected), score);
  measure(label + " unpadded", Buffer.from(body.replaceAll(/ +\n/g, "\n")), scanners, JSON.parse(expected), score);
}
measure("short rows", Buffer.from('{"ok":true}\n'.repeat(1200)), scanners,
  { records: 1200, matched: 0, count: 0, sum: 0, min: null, max: null }, score);
if (parsers) {
  for (const [label, extra] of [
    ["UTF-8", JSON.stringify("雪🌍".repeat(64))],
    ["escaped text", JSON.stringify('a"b\\c\n'.repeat(64))],
    ["numbers", JSON.stringify(Array.from({ length: 128 }, (_, i) => i))],
    ["long ASCII", JSON.stringify("x".repeat(4096))],
  ]) {
    const line = '{"x":' + extra + ',"cached":false,"status":200,"duration_ms":7}\n';
    const records = Math.floor(16384 / Buffer.byteLength(line));
    measure(label, Buffer.from(line.repeat(records)), scanners,
      { records, matched: records, count: records, sum: records * 7, min: 7, max: 7 }, score);
  }
}
if (rason) {
  const numbers = Array.from({ length: 128 }, (_, i) => i);
  const cases = [
    ["late fallback", [...numbers, false]],
    ["decimals", numbers.map(n => n + 0.5)],
  ];
  if (mixed) {
    const signed = numbers.map(n => -n - 0.5);
    const varied = [...signed];
    [true, null, "a,]", [1, 2], { id: 4 }, false, "雪", 1e-10].forEach((value, i) => {
      varied[15 + i * 16] = value;
    });
    cases.push(["1024 first", Array.from({ length: 1024 }, (_, i) => i)],
      ["negative", numbers.map(n => -n - 1)], ["signed decimal", signed], ["mixed", varied]);
  }
  if (hybrid) {
    cases.push(["spaces", "[" + numbers.join(", ") + "]"],
      ["exponents", "[" + numbers.map(n => n + "e+2").join(",") + "]"],
      ["alternating", numbers.map(n => n % 2 ? true : 7)],
      ["literals", numbers.slice(0, 126).map(n => [false, true, null][n % 3])]);
  }
  for (const [label, values] of cases) {
    const array = typeof values === "string" ? values : JSON.stringify(values);
    const line = '{"x":' + array + ',"cached":false,"status":200,"duration_ms":7}\n';
    const records = Math.floor(16384 / Buffer.byteLength(line));
    measure(label, Buffer.from(line.repeat(records)), scanners,
      { records, matched: records, count: records, sum: records * 7, min: 7, max: 7 }, score);
  }
}
const output = hybrid ? "hybrid" : mixed ? "mixed" : rason ? "rason" : parsers ? "parsers" : "blocks";
writeFileSync("build/" + output + ".json", JSON.stringify(report, null, 2) + "\n");
