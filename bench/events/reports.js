import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindEvents } from "../../examples/events/binding.js";
import { inputs } from "../staging/client.js";
import { cases } from "./cases.js";

const report = { node: process.version, cpu: cpus()[0].model, bytes: {}, calls: 256, cases: [] };
function load(name) {
  const code = readFileSync("build/" + name + ".wasm");
  report.bytes[name] = code.length;
  return bindEvents(new WebAssembly.Module(code));
}

const hand = load("events-hand");
const single = load("events");
const generic = load("reports-generic");
const generated = load("reports");

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round((sorted[9] + sorted[10]) / 2);
}

function measure(schema, label, body, expected) {
  const bytes = new TextEncoder().encode(body);
  const jobs = { generic: generic.schema(schema), generated: generated.schema(schema) };
  if (schema === "events") Object.assign(jobs, { single, hand });
  const order = Object.keys(jobs);
  const samples = Object.fromEntries(order.map(name => [name, []]));
  for (const kernel of Object.values(jobs)) assert.deepEqual(kernel.aggregate(bytes), expected);
  for (let round = 0; round < 24; round++) {
    for (const name of order) {
      const run = jobs[name].aggregate;
      let total = 0;
      const start = process.hrtime.bigint();
      for (let i = 0; i < report.calls; i++) {
        const { records, matched, sum } = run(bytes);
        total += records + matched + sum;
      }
      const elapsed = Number(process.hrtime.bigint() - start);
      assert.equal(total, report.calls * (expected.records + expected.matched + expected.sum));
      if (round >= 4) samples[name].push(Math.round(elapsed / report.calls));
    }
    order.push(order.shift());
  }
  const ns = Object.fromEntries(order.map(k => [k, median(samples[k])]));
  console.log(schema, label, ns, (ns.generic / ns.generated).toFixed(2) + "x");
  report.cases.push({ schema, label, bytes: bytes.length, expected, ns, samples });
}

for (const item of [...cases.filter(c => c.path === "/events"), inputs.find(i => i.label === "16KiB")]) {
  measure("events", item.label, item.body, JSON.parse(item.expected));
}

for (const name of ["misses", "errors"]) {
  for (const selectivity of [0, 50, 100]) {
    let body = "";
    const expected = { records: 256, matched: 0, sum: 0 };
    for (let i = 0; i < expected.records; i++) {
      const match = i % 2 * 50 < selectivity;
      const value = i * 17;
      const row = name === "misses"
        ? { cached: !match, response_bytes: value, region: "west" }
        : { status: match ? 503 : 200, duration_ms: value, path: "/api" };
      body += JSON.stringify(row) + "\n";
      if (match) {
        expected.matched++;
        expected.sum += value;
      }
    }
    measure(name, selectivity + "% matched", body, expected);
  }
}
writeFileSync("build/reports-bench.json", JSON.stringify(report, null, 2) + "\n");
