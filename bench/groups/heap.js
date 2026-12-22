// Count cumulative V8 allocations through consumption of each response.
// Hold the input bytes and expected body outside the measurement interval.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { getHeapStatistics } from "node:v8";
import { groupedWorker } from "../../examples/groups/http.js";
import { compactWorker } from "../../examples/groups/compact.js";
import { transferReader } from "../../test/transfer-reader.js";
import { groupInputs } from "./fixtures.js";
import { sizes } from "./limits.js";
import hono from "./hono.js";

const load = name => new WebAssembly.Module(readFileSync("build/groups-" + name + ".wasm"));
const names = sizes.map(n => "g" + n);
const module = load("combined");
const workers = {
  hono, combined: groupedWorker(module, names),
  packed: compactWorker(module, names), output: compactWorker(load("output"), names),
};
const allocated = () => getHeapStatistics().total_allocated_bytes;
if (!Number.isFinite(allocated())) throw new Error("Use Node.js with V8 total_allocated_bytes support");
const requests = 128;
const warmup = 4;
const rounds = 12;
const cases = [];
for (const { path, label, body, expected } of groupInputs()) {
  const input = Buffer.from(body);
  const answer = Buffer.from(expected);
  const order = Object.keys(workers);
  const runs = Object.fromEntries(order.map(name => [name, []]));
  for (let round = 0; round < warmup + rounds; round++) {
    for (const name of order) {
      const start = allocated();
      for (let i = 0; i < requests; i++) {
        const request = new Request("https://example.org" + path, { method: "POST" });
        Object.defineProperty(request, "body", { value: transferReader(input) });
        const response = await workers[name].fetch(request);
        assert.equal(response.status, 200);
        assert.ok(Buffer.from(await response.arrayBuffer()).equals(answer));
      }
      const bytes = (allocated() - start) / requests;
      if (round >= warmup) runs[name].push(bytes);
    }
    order.push(order.shift());
  }
  cases.push({ label, runs });
}
writeFileSync("build/group-output-heap.json", JSON.stringify({
  node: process.version, v8: process.versions.v8, requests, warmup, rounds, cases,
}, null, 2) + "\n");
