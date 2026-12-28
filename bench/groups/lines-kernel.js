// Measure the complete reduction on a resident JSONL window. Use all six
// call orders and check the original bytes and every result word per batch.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groupWindow } from "../../examples/groups/http.js";
import { lineInputs } from "./line-inputs.js";

const generated = process.argv.includes("--generated");
const names = ["ordered", "simdrows", generated ? "generated" : "rasonrows"];
const orders = [[0, 1, 2], [0, 2, 1], [1, 2, 0], [2, 1, 0], [2, 0, 1], [1, 0, 2]];
const records = 500;
const warmup = 6;
const rounds = 18;
const iterations = 1024;
const cases = [];
const kernels = names.map(name => {
  const rason = name === "rasonrows";
  const file = generated ? "build/groups-generated.wasm" : rason ? "build/rason-lines.wasm" : "build/groups-lines.wasm";
  const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file))).exports;
  const base = api.__input_base.value;
  const input = new Uint8Array(api.memory.buffer, base + 576, groupWindow);
  const result = new BigUint64Array(api.memory.buffer, base, 65);
  const descriptor = new Uint32Array(api.memory.buffer, base + 544, 4);
  const prefix = name === "generated" ? "akashi::generated"
    : rason ? "rason::lines" : name === "ordered" ? "akashi::auto16" : "akashi::lines";
  const aggregate = api[prefix + "::aggregate"];
  return (body, expected) => {
    input.set(body);
    descriptor.set([input.byteOffset, 0, body.length, 0]);
    result.fill(0xffffffffffffffffn);
    const start = process.threadCpuUsage();
    for (let i = 0; i < iterations; i++) aggregate(base, base + 544);
    const { user, system } = process.threadCpuUsage(start);
    assert.deepEqual([...result], expected);
    assert.ok(body.equals(input.subarray(0, body.length)));
    return user + system;
  };
});

for (const { label, json: { body }, expected } of lineInputs(records, generated)) {
  const groups = JSON.parse(expected).groups;
  const answer = [records, ...groups.flatMap(g => [g.count, g.sum, g.min ?? 0, g.max ?? 0])].map(BigInt);
  const samples = [];
  for (let round = 0; round < warmup + rounds; round++) {
    const sample = [];
    for (const i of orders[round % orders.length]) sample[i] = kernels[i](body, answer);
    if (round >= warmup) samples.push(sample);
  }
  cases.push({ label, bytes: body.length, samples });
}
console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, names, records,
  warmup, rounds, iterations, cases }, null, 2));
