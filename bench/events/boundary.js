import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindEvents } from "../../examples/events/binding.js";
import { nestedInputs, statsInputs } from "../staging/stats.js";

const code = readFileSync("build/reports.wasm");
const module = new WebAssembly.Module(code);
const kernel = bindEvents(module).schema("latency");
const api = new WebAssembly.Instance(module).exports;
const base = api.__input_base.value;
const memory = api.memory.buffer;
const input = new Uint8Array(memory, memory.byteLength - kernel.capacity);
const view = new DataView(memory, base);
const describe = api["akashi::latency::operation"];
const aggregate = api["akashi::latency::aggregate"];
const output = base + 56;
const slice = base + 24;
view.setBigUint64(24, BigInt(input.byteOffset), true);
const report = { cpu: cpus()[0].model, node: process.version, moduleBytes: code.length, cases: [] };

function checksum({ records, matched, sum, min, max }) {
  return records + matched + sum + min + max;
}

function resident() {
  aggregate(output, slice);
  return view.getUint32(56, true) + view.getUint32(64, true) + Number(view.getBigUint64(72, true))
    + view.getUint32(80, true) + view.getUint32(88, true);
}

function measure(label, bytes, expected) {
  assert.deepEqual(kernel.aggregate(bytes), expected);
  const prefix = { ...expected, consumed: bytes.length };
  assert.deepEqual(kernel.prefix(bytes), prefix);
  const value = checksum(expected);
  const calls = Math.min(8192, 4194304 / bytes.length);
  input.set(bytes);
  view.setUint32(32, bytes.length, true);
  // The metadata call writes one result word. The empty aggregate also
  // exercises the actual five-word return convention without parsing a row.
  const jobs = [
    ["metadata", 65536, 4, () => {
      describe(base);
      return view.getUint32(0, true);
    }],
    ["empty", 32768, 0, resident, 0],
    ["copy", 16384, bytes.at(-1), () => {
      input.set(bytes);
      return input[bytes.length - 1];
    }],
    ["resident", calls, value, resident],
    ["aggregate", calls, value, () => checksum(kernel.aggregate(bytes))],
    ["prefix", calls, value + bytes.length, () => {
      const part = kernel.prefix(bytes);
      return checksum(part) + part.consumed;
    }],
  ];
  const samples = Object.fromEntries(jobs.map(([name]) => [name, []]));
  for (let round = 0; round < 24; round++) {
    for (const [name, count, check, run, length = bytes.length] of jobs) {
      view.setUint32(32, length, true);
      let total = 0;
      const start = process.hrtime.bigint();
      for (let i = 0; i < count; i++) total += run();
      const elapsed = Number(process.hrtime.bigint() - start) / count;
      assert.equal(total, check * count);
      if (round >= 4) samples[name].push(+elapsed.toFixed(2));
    }
    jobs.push(jobs.shift());
  }
  assert.deepEqual(input.subarray(0, bytes.length), bytes);
  const ns = {};
  for (const [name, group] of Object.entries(samples)) {
    const sorted = [...group].sort((a, b) => a - b);
    ns[name] = +((sorted[9] + sorted[10]) / 2).toFixed(2);
  }
  console.log(label, bytes.length, ns);
  report.cases.push({ label, bytes: bytes.length, expected, ns, samples });
}

for (const [label, fixture] of [["flat", statsInputs[0]], ["nested", nestedInputs[0]]]) {
  const block = new TextEncoder().encode(fixture.body);
  const expected = JSON.parse(fixture.expected);
  for (const size of [64, 1024, 16384]) {
    const part = { ...expected };
    for (const key of ["records", "matched", "count", "sum"]) part[key] *= size / block.length;
    measure(label, block.subarray(0, size), size === 64
      ? { records: 1, matched: 1, count: 1, sum: 7, min: 7, max: 7 } : part);
  }
}
writeFileSync("build/boundary.json", JSON.stringify(report, null, 2) + "\n");
