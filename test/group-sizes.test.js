import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { measureFormats } from "../bench/staging/formats.js";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { largeSizes, sizeInputs } from "../bench/groups/size-inputs.js";
import { isolatedSizeWorker, sizeWorker } from "../bench/groups/sizes.js";
import { validateFormats } from "../bench/groups/format-stats.js";
import { schedule } from "../bench/groups/shared-inputs.js";
import { gate } from "../bench/staging/gate.js";
import { largeNames, selectedVariants, variants } from "../bench/staging/variants.js";
import { producers } from "../build/group-sdk/reports.js";
import { encodeRows } from "../bench/groups/wire-inputs.js";

const { latency } = producers;
const inputs = sizeInputs(latency.contentType);
test("small-batch comparison uses the generated route and producer with all sizes and media", async () => {
  assert.deepEqual(selectedVariants(["--group-sizes"]), ["sizes"]);
  assert.deepEqual(variants({ sizes: "local" }), ["sizes"]);
  const module = new WebAssembly.Module(readFileSync("build/group-sdk/reports.wasm"));
  const app = sizeWorker(module);
  const post = (id, type, body) => app.fetch(new Request("https://example.org/latency?cell=" + id,
    { method: "POST", headers: { "Content-Type": type }, body }));
  assert.equal((await post("32", "application/json", "{}")).status, 404);
  assert.equal((await post("01", "application/json", "{}")).status, 415);
  await Promise.all(inputs.map(async f => {
    const body = f.arm === "compact" ? latency.encode(f.rows) : encodeRows(f.rows, f.arm);
    assert.equal(body.length, f.bytes);
    const res = await post(f.label, f.type, body);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), f.expected);
  }));
});

test("the size report validates wire lengths without diagnostic reader counters", () => {
  const samples = schedule(4, 3).flatMap(({ round, cells }, i) => cells.map((cell, lane) => ({
    variant: "sizes", cell, index: i * 4 + lane, lane, round, first: false, reused: true,
    bytes: inputs[cell].bytes, producerUs: 0, encodedMs: 0, readyMs: 1,
    sentMs: 2, headersMs: 3, ms: 4, cpu: 0, wall: 1, status: 200, ok: true, outcome: "ok",
  })));
  const run = { samples, clients: 4, rounds: 3 };
  assert.equal(validateFormats(run, inputs, "sizes").length, 48);
  samples[0].bytes++;
  assert.throws(() => validateFormats(run, inputs, "sizes"));
});

test("the recorded size comparison preserves missing samples and pools available observations", () => {
  const report = execFileSync(process.execPath, ["bench/groups/format-report.js", "--sizes"], { encoding: "utf8" });
  assert.match(report, /^1152 1152 0 .* 403 358 0 /m);
  assert.match(report, /^\| 1 \| 1 .* \| n\/a \| n\/a \| n\/a \| 0.30 \|$/m);
  assert.match(report, /^\| all \| 4096 .* \| 6.06 \| 1.42 \| 4.28 \|$/m);
});

test("each large-batch Worker accepts only its own cells and handles full-size uploads", async () => {
  assert.deepEqual(selectedVariants(["--group-large"]), largeNames);
  assert.deepEqual(variants(Object.fromEntries(largeNames.map(n => [n, "local"]))), largeNames);
  assert.throws(() => variants({ compact: "local" }));
  const module = new WebAssembly.Module(readFileSync("build/group-sdk/reports.wasm"));
  const cases = sizeInputs(latency.contentType, largeSizes);
  assert.deepEqual(cases.slice(12, 16).map(f => f.bytes), [1558911, 1558911, 169660, 135348]);
  for (const [arm, name] of largeNames.entries()) {
    const worker = gate(isolatedSizeWorker(arm ? module : null, arm), 2 * 1024 * 1024);
    const post = (input, body) => worker.fetch(new Request("https://example.org/latency?cell=" + input.label, {
      method: "POST", body, headers: { "X-Stage-Key": "local", "Content-Type": input.type, "Content-Length": String(body.length) },
    }), { STAGE_KEY: "local" });
    assert.equal((await post(cases[(arm + 1) % 4], "x")).status, 404);
    assert.equal((await post(cases[arm], new Uint8Array(2097153))).status, 413);
    for (const input of cases.filter(f => f.arm === name && !f.warm)) {
      const body = arm === 3 ? latency.encode(input.rows) : encodeRows(input.rows, name);
      assert.equal(body.length, input.bytes);
      const res = await post(input, body);
      assert.equal(res.status, 200);
      assert.equal(await res.text(), input.expected);
    }
  }
});

test("each producer warms four origins and reuses its own connections for timed uploads", async t => {
  const endpoints = {};
  const inputs = sizeInputs(latency.contentType, largeSizes);
  const module = new WebAssembly.Module(readFileSync("build/group-sdk/reports.wasm"));
  const sockets = new Set();
  for (const [arm, name] of largeNames.entries()) {
    const worker = gate(isolatedSizeWorker(arm ? module : null, arm), 2 * 1024 * 1024);
    const server = createServer(async (req, res) => {
      sockets.add(req.socket);
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const request = new Request("http://localhost" + req.url, {
        method: "POST", headers: req.headers, body: Buffer.concat(chunks),
      });
      const response = await worker.fetch(request, { STAGE_KEY: "local" });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    endpoints[name] = "http://127.0.0.1:" + server.address().port;
  }
  const run = await measureFormats(endpoints, "local", { clients: 4 });
  assert.equal(sockets.size, 16);
  for (const s of run.samples) {
    assert.equal(s.reused, s.round >= 0);
    Object.assign(s, { outcome: "ok", cpu: 0, wall: 0 });
  }
  assert.equal(validateFormats(run, inputs, "large").length, 48);
  const last = run.samples.at(-1);
  const original = last.variant;
  last.variant = last.variant === "compact" ? "jsonl" : "compact";
  assert.throws(() => validateFormats(run, inputs, "large"));
  last.variant = original;
  run.samples[0].variant = run.samples[4].variant;
  assert.throws(() => validateFormats(run, inputs, "large"));
});
