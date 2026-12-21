import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindEvents } from "../../examples/events/binding.js";
import { inputs } from "../staging/client.js";
import { cases } from "./cases.js";
import { js } from "./js.js";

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

function measure(schema, label, body, expected, javascript = js) {
  const bytes = new TextEncoder().encode(body);
  const jobs = { generic: generic.schema(schema), generated: generated.schema(schema), javascript };
  const { operation } = jobs.generated;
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
        const part = run(bytes);
        total += part.records + part.matched + (part[operation] ?? 0);
      }
      const elapsed = Number(process.hrtime.bigint() - start);
      assert.equal(total, report.calls * (expected.records + expected.matched + (expected[operation] ?? 0)));
      if (round >= 4) samples[name].push(Math.round(elapsed / report.calls));
    }
    order.push(order.shift());
  }
  const ns = Object.fromEntries(order.map(k => [k, median(samples[k])]));
  console.log(schema, label, ns, (ns.generic / ns.generated).toFixed(2) + "x generic", (ns.javascript / ns.generated).toFixed(2) + "x JS");
  report.cases.push({ schema, label, bytes: bytes.length, expected, ns, samples });
}

for (const item of [...cases.filter(c => c.path === "/events"), inputs.find(i => i.label === "16KiB")]) {
  measure("events", item.label, item.body, JSON.parse(item.expected));
}

// These fixtures contain only valid JSON objects with canonical numbers and
// unique keys. Give JSON.parse a direct predicate and no error handling.
function control(operation, select) {
  const decoder = new TextDecoder();
  return {
    aggregate(bytes) {
      const text = decoder.decode(bytes);
      let records = 0;
      let matched = 0;
      let result = operation === "min" || operation === "max" ? null : 0;
      for (let start = 0; start < text.length;) {
        let end = text.indexOf("\n", start);
        if (end < 0) end = text.length;
        const value = select(JSON.parse(text.slice(start, end)));
        start = end + 1;
        records++;
        if (value === null) continue;
        matched++;
        if (operation === "min") result = result === null ? value : Math.min(result, value);
        else if (operation === "max") result = result === null ? value : Math.max(result, value);
        else result += value;
      }
      return { records, matched, [operation]: result };
    },
  };
}

for (const [name, operation, fixture, select] of [
  ["misses", "sum",
    (match, value) => ({ cached: !match, response_bytes: value, region: "west" }),
    row => row.cached === false ? row.response_bytes : null],
  ["errors", "sum",
    (match, value) => ({ status: match ? 503 : 200, duration_ms: value, path: "/api" }),
    row => row.status >= 500 && row.status <= 599 ? row.duration_ms : null],
  ["outages", "count",
    (match, _, i) => ({ status: match || (i & 2) ? 503 : 200, cached: !match && !!(i & 2), path: "/api" }),
    row => row.status >= 500 && row.status <= 599 && row.cached === false ? 1 : null],
  ["fastest", "min",
    (match, value) => ({ status: match ? 200 : 503, duration_ms: value, path: "/api" }),
    row => row.status >= 200 && row.status <= 299 ? row.duration_ms : null],
  ["slowest", "max",
    (match, value, i) => ({ cached: !match && !!(i & 2), status: match || (i & 2) ? 200 : 503, duration_ms: value }),
    row => row.cached === false && row.status >= 200 && row.status <= 299 ? row.duration_ms : null],
]) {
  const javascript = control(operation, select);
  for (const selectivity of [0, 50, 100]) {
    let body = "";
    const values = [];
    for (let i = 0; i < 256; i++) {
      const match = i % 2 * 50 < selectivity;
      const value = i * 17;
      body += JSON.stringify(fixture(match, value, i)) + "\n";
      if (match) values.push(value);
    }
    const expected = {
      count: values.length, sum: values.reduce((a, b) => a + b, 0),
      min: values[0] ?? null, max: values.at(-1) ?? null,
    };
    measure(name, selectivity + "% matched", body,
      { records: 256, matched: values.length, [operation]: expected[operation] }, javascript);
  }
}
writeFileSync("build/reports-bench.json", JSON.stringify(report, null, 2) + "\n");
