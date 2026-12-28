// Replay the 26 JSONL windows of one upload without HTTP or result encoding.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groupWindow } from "../../examples/groups/http.js";
import { accumulate, renderGroups } from "../../examples/groups/compact.js";
import { arms, calls, copies, layouts } from "./shared-cases.js";
import { sharedInputs } from "./shared-inputs.js";

const module = new WebAssembly.Module(readFileSync("build/groups-shared.wasm"));
const api = new WebAssembly.Instance(module).exports;
const base = api.__input_base.value;
const buffer = api.memory.buffer;
const input = new Uint8Array(buffer, base + 576, groupWindow);
const descriptor = new Uint32Array(buffer, base + 544, 4);
const result = new Uint32Array(buffer, base, 130);
const touch = api["akashi::touch::touch"];
const aggregate = api["akashi::generated::aggregate"];
descriptor[0] = input.byteOffset;
const names = arms.slice(4);
const iterations = 128;
const warmup = 8;
const rounds = 24;
const fixtures = sharedInputs();
const cases = [];

for (const layout of layouts) {
  const { body, expected } = fixtures.find(f => f.layout === layout);
  const windows = [];
  let checksum = 0;
  for (let offset = 0; offset < body.length;) {
    const part = body.subarray(offset, offset + groupWindow);
    const length = part.lastIndexOf(10) + 1;
    assert.ok(length);
    windows.push(new Uint8Array(part.buffer, part.byteOffset, length));
    checksum += length + part[0] + part[length - 1];
    offset += length;
  }
  function run(mode) {
    const writes = mode & 1 ? copies : 0;
    const repeats = mode & 2 ? calls : 0;
    const totals = new Uint32Array(146);
    for (let j = 0; j < 16; j++) totals[3 + j * 9] = j * 10 + 9;
    let sum = 0;
    const start = process.threadCpuUsage();
    for (let n = 0; n < iterations; n++) {
      totals[0] = 0;
      for (let i = 4; i < totals.length; i += 9) totals.fill(0, i, i + 7);
      for (const block of windows) {
        for (let i = 0; i < writes; i++) input.set(block);
        input.set(block);
        descriptor[2] = block.length;
        for (let i = 0; i < repeats; i++) {
          touch(base, base + 544);
          sum += result[0];
        }
        aggregate(base, base + 544);
        accumulate(totals, result);
      }
    }
    const { user, system } = process.threadCpuUsage(start);
    assert.equal(sum, checksum * iterations * repeats);
    assert.equal(renderGroups(totals), expected.trimEnd());
    return user + system;
  }
  const samples = [];
  for (let round = -warmup; round < rounds; round++) {
    const sample = [];
    for (const offset of [0, 1, 3, 2]) {
      const i = (round + offset) & 3;
      sample[i] = run(i);
    }
    if (round >= 0) samples.push(sample);
  }
  cases.push({ layout, windows: windows.length, bytes: body.length, samples });
}
console.log(JSON.stringify({ node: process.version, v8: process.versions.v8, names, iterations, warmup,
  rounds, calls, copies, cases }, null, 2));
