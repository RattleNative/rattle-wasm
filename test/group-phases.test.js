import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { phaseInputs } from "../bench/groups/phase-inputs.js";
import { phaseWorker } from "../bench/groups/probe.js";
import { steps } from "../bench/groups/steps.js";
import { groupWindow } from "../examples/groups/http.js";
import { transferReader } from "./transfer-reader.js";

const module = new WebAssembly.Module(readFileSync("build/groups-phases.wasm"));

function post(app, path, bytes) {
  const req = new Request("https://example.org" + path, { method: "POST",
    headers: { "Content-Length": String(bytes.length) } });
  Object.defineProperty(req, "body", { value: transferReader(bytes) });
  return app.fetch(req);
}

test("one grouped module handles mixed stages with transferred buffers and delayed responses", async () => {
  const api = new WebAssembly.Instance(module).exports;
  assert.equal(api.memory.buffer.byteLength, 65536);
  const app = phaseWorker(module);
  const inputs = [16, 256, 1024].flatMap(phaseInputs);
  const replies = await Promise.all(inputs.map(f => post(app, f.path, Buffer.from(f.body))));
  assert.equal(new Set(inputs.map(f => f.expected.length)).size, 6);
  for (const [i, res] of replies.entries()) {
    assert.equal(res.status, 200);
    assert.equal(await res.text(), inputs[i].expected);
  }
});

test("the parser includes out-of-range matches and preserves high sum words", async () => {
  const app = phaseWorker(module);
  const row = '{"cached":false,"status":204,"duration_ms":4294967295}';
  const data = Buffer.from(row + "\n\n{bad}\n" + row);
  const call = step => post(app, "/g16?step=" + step, data);
  assert.deepEqual(await (await call("parsed")).json(), { records: 4, matched: 2, sum: 8589934590 });
  assert.deepEqual(await (await call("lines")).json(), { total: 4 });
  assert.deepEqual(await (await call("bridge")).json(), await (await call("read")).json());
  assert.ok((await (await call("grouped")).json()).groups.every(g => g.count === 0));
  assert.equal((await call("unknown")).status, 404);
  for (const step of steps) {
    assert.equal((await post(app, "/g16?step=" + step, Buffer.alloc(groupWindow, 32))).status, 413);
  }
});

test("one-origin staging balances stage order and checks header and body timing", async t => {
  const { measure } = await import("../bench/staging/client.js");
  const { selectInputs } = await import("../bench/staging/stats.js");
  const { selectedVariants } = await import("../bench/staging/variants.js");
  const args = ["--group-phases"];
  const fixtures = selectInputs(args);
  assert.deepEqual(selectedVariants(args), ["phases"]);
  t.mock.method(globalThis, "fetch", async url => {
    const input = fixtures.find(f => f.label === url.searchParams.get("step"));
    return new Response(input.expected, { headers: { "X-Stage-First": "0" } });
  });
  const run = await measure({ phases: "https://example.org" }, "local", { fixtures, clients: 1 });
  assert.equal(run.samples.length, 43);
  const timed = run.samples.filter(r => r.phase === "timed");
  const pairs = new Set();
  for (let i = 0; i < 6; i++) {
    const labels = timed.slice(i * 6, i * 6 + 6).map(r => r.label);
    assert.equal(new Set(labels).size, 6);
    for (let j = 1; j < 6; j++) pairs.add(labels[j - 1] + "/" + labels[j]);
    assert.equal(new Set(timed.filter((_, j) => j % 6 === i).map(r => r.label)).size, 6);
  }
  assert.equal(pairs.size, 30);
  for (const r of run.samples) Object.assign(r, { outcome: "ok", cpu: 1, wall: 1 });
  const report = () => execFileSync(process.execPath, ["bench/staging/report.js", ...args, "-"], {
    input: JSON.stringify(run), encoding: "utf8", stdio: "pipe",
  });
  assert.match(report(), /parsed headers ms .* body ms/);
  timed[0].headersMs = timed[0].ms + 1;
  assert.throws(report, /Invalid response header timing/);
});
