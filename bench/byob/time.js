import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { runtimeInputs } from "../staging/stats.js";
import { replay } from "./resident.js";

const code = readFileSync("build/fused-hybrid.wasm");
const module = new WebAssembly.Module(code);
const warmup = 12;
const rounds = 36;
const cases = [];
for (const fixture of runtimeInputs([64])) {
  const jobs = replay(module, fixture);
  const calls = { copy: 4096, resident: 512, complete: 512 };
  const order = Object.keys(calls);
  const cpuUs = Object.fromEntries(order.map(key => [key, []]));
  const wallUs = Object.fromEntries(order.map(key => [key, []]));
  for (let i = 0; i < warmup + rounds; i++) {
    for (const key of order) {
      const { run, expected } = jobs[key];
      let total = 0;
      const start = process.threadCpuUsage();
      const begin = process.hrtime.bigint();
      for (let j = 0; j < calls[key]; j++) total += run();
      const elapsed = Number(process.hrtime.bigint() - begin);
      const { user, system } = process.threadCpuUsage(start);
      assert.equal(total, expected * calls[key]);
      jobs.verify();
      if (i >= warmup) {
        cpuUs[key].push(+((user + system) / calls[key]).toFixed(4));
        wallUs[key].push(+(elapsed / calls[key] / 1000).toFixed(4));
      }
    }
    order.push(order.shift());
  }
  cases.push({ label: fixture.label, blocks: jobs.blocks, calls, cpuUs, wallUs });
}
const report = {
  cpu: cpus()[0].model, node: process.version, warmup, rounds,
  wasm_sha256: createHash("sha256").update(code).digest("hex"), cases,
};
writeFileSync("build/resident.json", JSON.stringify(report, null, 2) + "\n");
