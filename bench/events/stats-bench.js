import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindEvents } from "../../examples/events/binding.js";
import { stats } from "./stats.js";
import { statsInputs, nestedInputs } from "../staging/stats.js";

const nested = process.argv.includes("--nested");
const report = { node: process.version, cpu: cpus()[0].model, calls: 256, modules: {}, cases: [] };

function load(name) {
  const code = readFileSync("build/" + name + ".wasm");
  report.modules[name] = code.length;
  return bindEvents(new WebAssembly.Module(code));
}

function scalarJobs() {
  // Each scalar call copies the input again into the same Wasm instance.
  const wasm = load("stats-bench");
  const count = wasm.schema("count").aggregate;
  const sum = wasm.schema("sum").aggregate;
  const min = wasm.schema("min").aggregate;
  const max = wasm.schema("slowest").aggregate;
  function separate(bytes, counted) {
    const totals = sum(bytes);
    return { ...totals, count: counted ?? totals.matched, min: min(bytes).min, max: max(bytes).max };
  }
  return {
    single: wasm.schema("latency").aggregate,
    three: bytes => separate(bytes),
    four: bytes => separate(bytes, count(bytes).count),
    javascript: stats.aggregate,
  };
}

const jobs = nested ? {
  single: load("reports").schema("latency").aggregate,
  restart: load("reports-restart").schema("latency").aggregate,
  generic: load("reports-generic").schema("latency").aggregate,
  javascript: stats.aggregate,
} : scalarJobs();

function measure(label, body, expected) {
  const input = new TextEncoder().encode(body);
  const order = Object.keys(jobs);
  const samples = Object.fromEntries(order.map(key => [key, []]));
  for (const run of Object.values(jobs)) assert.deepEqual(run(input), expected);
  for (let round = 0; round < 24; round++) {
    for (const key of order) {
      const run = jobs[key];
      let checksum = 0;
      const start = process.hrtime.bigint();
      for (let i = 0; i < report.calls; i++) {
        const part = run(input);
        checksum += part.records + part.matched + part.count + part.sum + part.min + part.max;
      }
      const elapsed = Number(process.hrtime.bigint() - start);
      assert.equal(checksum, report.calls * Object.values(expected).reduce((a, b) => a + b, 0));
      if (round >= 4) samples[key].push(Math.round(elapsed / report.calls));
    }
    order.push(order.shift());
  }
  const ns = {};
  for (const [key, values] of Object.entries(samples)) {
    const sorted = [...values].sort((a, b) => a - b);
    ns[key] = Math.round((sorted[9] + sorted[10]) / 2);
  }
  console.log(label, ns);
  report.cases.push({ label, bytes: input.length, expected, ns, samples });
}

const { body, expected, label } = statsInputs[0];
measure(label, body, JSON.parse(expected));
for (const [label, cached, extra] of [["all", false, {}], ["none", true, {}], ["nested", false, { tags: [1, 2] }]]) {
  let body = "";
  for (let i = 0; i < 256; i++) {
    body += JSON.stringify({ cached, status: 200, duration_ms: i, ...extra }) + "\n";
  }
  const matched = cached ? 0 : 256;
  measure(label, body, { records: 256, matched, count: matched, sum: matched * 255 / 2,
    min: cached ? null : 0, max: cached ? null : 255 });
}
if (nested) {
  const mixed = nestedInputs[0];
  measure(mixed.label, mixed.body, JSON.parse(mixed.expected));
  for (const [label, row, records] of [
    ["array first", i => ({ tags: [1, 2], cached: false, status: 200, duration_ms: i }), 256],
    ["object middle", i => ({ cached: false, meta: { id: 4, name: "west" }, status: 200, duration_ms: i }), 256],
    ["deep", i => ({ cached: false, status: 200, duration_ms: i, meta: { x: [{ a: true }] } }), 256],
    ["numeric leaf", i => ({ cached: false, status: 200, duration_ms: i, tags: Array.from({ length: 32 }, (_, n) => n) }), 160],
    ["UTF-8 key", i => ({ cached: false, status: 200, duration_ms: i, "☃": "雪" }), 256],
  ]) {
    const body = Array.from({ length: records }, (_, i) => JSON.stringify(row(i)) + "\n").join("");
    measure(label, body, { records, matched: records, count: records,
      sum: records * (records - 1) / 2, min: 0, max: records - 1 });
  }
}
const file = nested ? "build/nested-bench.json" : "build/stats-bench.json";
writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
