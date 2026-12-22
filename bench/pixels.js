// Measure a single window, with and without the host copy into the shared page.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindByteExports } from "../examples/bytes.js";
import { summarize, summarizePacked } from "./bytes/rgba.js";
import { selectInputs } from "./staging/stats.js";

const modules = {};
function load(name, path) {
  const code = readFileSync(path);
  const api = new WebAssembly.Instance(new WebAssembly.Module(code)).exports;
  const { buffer } = api.memory;
  assert.equal(buffer.byteLength, 65536);
  modules[name] = { bytes: code.length, sha256: createHash("sha256").update(code).digest("hex"), memory: buffer.byteLength };
  const base = api.__input_base.value;
  const symbol = "akashi::rgba::summary";
  const binding = bindByteExports(api)(symbol);
  const result = new DataView(buffer, base, 24);
  const call = api[symbol];
  return {
    ...binding,
    resident() {
      call(base, base + 24);
      return result;
    },
  };
}

const scalar = load("scalar", "build/fused-scalar-hybrid.wasm");
const wasm = load("wasm", "build/fused-hybrid.wasm");
const fixture = selectInputs(["--runtime"]).find(input => input.label === "rgba-16KiB");
const warmup = 7;
const rounds = 14;

function total(view) {
  return view.getUint32(0, true) + view.getUint32(8, true) + view.getUint32(16, true);
}

function measure(input) {
  const expected = summarize(input);
  assert.deepEqual(summarizePacked(input), expected);
  const check = expected.pixels + expected.opaque + expected.luma;
  for (const kernel of [scalar, wasm]) {
    const { result } = kernel.run(input);
    assert.deepEqual([0, 8, 16].map(i => Number(result.getBigUint64(i, true))), Object.values(expected));
    assert.equal(total(kernel.resident()), check);
  }
  const target = wasm.run(input).bytes;
  const jobs = [
    ["copy", 16384, input[0] + input.at(-1), () => {
      target.set(input);
      return target[0] + target[target.length - 1];
    }],
    ["scalarResident", 1024, check, () => total(scalar.resident())],
    ["wasmResident", 4096, check, () => total(wasm.resident())],
    ["scalar", 1024, check, () => total(scalar.run(input).result)],
    ["wasm", 4096, check, () => total(wasm.run(input).result)],
    ["js-packed", 1024, check, () => {
      const { pixels, opaque, luma } = summarizePacked(input);
      return pixels + opaque + luma;
    }],
    ["js", 1024, check, () => {
      const { pixels, opaque, luma } = summarize(input);
      return pixels + opaque + luma;
    }],
  ];
  const runs = Object.fromEntries(jobs.map(([key, calls]) => [key, { calls, us: [] }]));
  for (let round = 0; round < warmup + rounds; round++) {
    for (const [key, calls, value, run] of jobs) {
      let sum = 0;
      const start = process.hrtime.bigint();
      for (let i = 0; i < calls; i++) sum += run();
      const us = Number(process.hrtime.bigint() - start) / calls / 1000;
      assert.equal(sum, value * calls);
      if (round >= warmup) runs[key].us.push(+us.toFixed(4));
    }
    jobs.push(jobs.shift());
  }
  return { size: input.length, expected, runs };
}

const kernels = [measure(fixture.body), measure(Buffer.alloc(wasm.capacity, fixture.body))];
const results = { node: process.version, cpu: cpus()[0].model, modules, kernelWarmup: warmup, kernels };
writeFileSync("build/pixel-kernels.json", JSON.stringify(results, null, 2) + "\n");
