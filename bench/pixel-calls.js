// Replay a complete 1 MiB upload without HTTP or asynchronous stream reads.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { pixelStage } from "./pixel-stages.js";
import { selectInputs } from "./staging/stats.js";

const code = readFileSync("build/fused-hybrid.wasm");
const module = new WebAssembly.Module(code);
const { body, expected } = selectInputs(["--runtime"]).find(f => f.label === "rgba-1MiB");
const windowSize = 32728;
const blocks = [];
for (let i = 0; i < body.length; i += windowSize) blocks.push(body.subarray(i, i + windowSize));

function job(mode) {
  const { run, capacity } = pixelStage(new WebAssembly.Instance(module).exports, mode === "calls" ? "full" : mode);
  const input = mode === "calls" ? Array(blocks.length).fill(new Uint8Array()) : blocks;
  assert.equal(capacity, windowSize);
  const check = JSON.parse(expected);
  if (mode !== "full") check.opaque = check.luma = 0;
  if (mode === "calls") check.pixels = 0;
  function replay() {
    let pixels = 0;
    let opaque = 0;
    let luma = 0;
    for (const block of input) {
      const { result } = run(block);
      pixels += result.getUint32(0, true);
      opaque += result.getUint32(8, true);
      luma += result.getUint32(16, true);
    }
    return { pixels, opaque, luma };
  }
  assert.deepEqual(replay(), check);
  return { mode, replay, check, calls: ["read", "calls"].includes(mode) ? 8192 : mode === "full" ? 128 : 512 };
}

const jobs = ["read", "calls", "copy", "empty", "full"].map(job);
const runs = Object.fromEntries(jobs.map(({ mode, calls }) => [mode, { calls, cpuUs: [], wallUs: [] }]));
const warmup = 10;
for (let round = 0; round < warmup + 25; round++) {
  for (const { mode, replay, check, calls } of jobs) {
    let sum = 0;
    const cpu = process.threadCpuUsage();
    const start = process.hrtime.bigint();
    for (let i = 0; i < calls; i++) {
      const { pixels, opaque, luma } = replay();
      sum += pixels + opaque + luma;
    }
    const us = Number(process.hrtime.bigint() - start) / calls / 1000;
    const { user, system } = process.threadCpuUsage(cpu);
    assert.equal(sum, calls * (check.pixels + check.opaque + check.luma));
    if (round >= warmup) {
      runs[mode].cpuUs.push(+((user + system) / calls).toFixed(4));
      runs[mode].wallUs.push(+us.toFixed(4));
    }
  }
  jobs.push(jobs.shift());
}
const details = {
  cpu: cpus()[0].model, node: process.version, warmup,
  wasm_sha256: createHash("sha256").update(code).digest("hex"),
  bytes: body.length, windowSize, windows: blocks.length, tail: blocks.at(-1).length, runs,
};
writeFileSync("build/pixel-calls.json", JSON.stringify(details, null, 2) + "\n");
