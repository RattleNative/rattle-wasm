import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { variants, selectedVariants } from "../bench/staging/variants.js";
import { memoryPercentiles, sampledCpu, samplesByRun } from "../bench/staging/sampled.js";
import { gate } from "../bench/staging/gate.js";
import { bodyWorker } from "../bench/staging/bodies.js";
import { inputs, measure } from "../bench/staging/client.js";
import honoStats from "../bench/events/hono-stats.js";
import { bufferInputs, nestedInputs, selectInputs, statsInputs } from "../bench/staging/stats.js";
import hono from "../bench/events/hono.js";
import { bindEvents } from "../examples/events/binding.js";
import { createWorker } from "../examples/events/fetch.js";

test("staging rejects unrelated traffic before calling either handler", async () => {
  const { fetch } = gate({ fetch() { throw new Error("Unexpected handler call"); } });
  for (const [key, length, status] of [
    [undefined, 1, 404], ["wrong", 1, 404], ["test", undefined, 413], ["test", 1048577, 413],
  ]) {
    const headers = new Headers({ "X-Stage-Key": key });
    if (length) headers.set("Content-Length", length);
    assert.equal((await fetch({ headers }, { STAGE_KEY: "test" })).status, status);
  }
});

test("the staging driver pairs exact responses and separates initial calls from timed requests", async t => {
  const wasm = new WebAssembly.Module(readFileSync("build/events.wasm"));
  const apps = { hono: gate(hono), wasm: gate(createWorker(bindEvents(wasm))) };
  t.mock.method(globalThis, "fetch", (url, init) => {
    const req = new Request(url, init);
    req.headers.set("Content-Length", Buffer.byteLength(init.body));
    return apps[url.hostname].fetch(req, { STAGE_KEY: "test" });
  });
  const endpoints = { hono: "https://hono", wasm: "https://wasm" };
  const result = await measure(endpoints, "test", { rounds: 2, clients: 2 });
  assert.ok(result.samples.every(s => s.ok && (s.phase === "initial") === s.first));
  assert.equal(result.samples.filter(s => s.phase === "timed").length, inputs.length * 8);
  assert.equal(inputs.at(-1).body.length, 1048576);
  await assert.rejects(measure(endpoints, "wrong"), /returned 404/);
});

test("latency staging checks the same one-pass measurements in Hono and Wasm", async t => {
  const wasm = new WebAssembly.Module(readFileSync("build/reports.wasm"));
  const apps = {
    hono: gate(honoStats),
    wasm: gate(createWorker(bindEvents(wasm), { "/http/latency": "latency" })),
  };
  t.mock.method(globalThis, "fetch", (url, init) => {
    const req = new Request(url, init);
    req.headers.set("Content-Length", Buffer.byteLength(init.body));
    return apps[url.hostname].fetch(req, { STAGE_KEY: "test" });
  });
  const endpoints = { hono: "https://hono", wasm: "https://wasm" };
  assert.equal(selectInputs([], inputs), inputs);
  for (const [flag, fixtures] of [["--stats", statsInputs], ["--nested", nestedInputs]]) {
    assert.equal(selectInputs([flag]), fixtures);
    assert.deepEqual(fixtures.map(input => input.body.length), [16384, 1048576]);
    const result = await measure(endpoints, "test", { fixtures, clients: 2, rounds: 1 });
    assert.equal(result.samples.length, 14);
    assert.ok(result.samples.every(s => s.ok && s.first === (flag === "--stats" && s.phase === "initial")));
  }
});

test("buffer staging pairs two Wasm readers and uses distinct response sizes", async t => {
  const module = new WebAssembly.Module(readFileSync("build/reports.wasm"));
  const make = () => gate(createWorker(bindEvents(module), { "/http/latency": "latency" }));
  const apps = { before: make(), wasm: make() };
  t.mock.method(globalThis, "fetch", (url, init) => {
    const req = new Request(url, init);
    req.headers.set("Content-Length", Buffer.byteLength(init.body));
    return apps[url.hostname].fetch(req, { STAGE_KEY: "test" });
  });
  const endpoints = { before: "https://before", wasm: "https://wasm" };
  const fixtures = selectInputs(["--buffers"]);
  assert.equal(fixtures, bufferInputs);
  assert.deepEqual(fixtures.map(input => input.body.length), [64, 1024, 16384]);
  assert.equal(new Set(fixtures.map(input => input.expected.length)).size, 3);
  const result = await measure(endpoints, "test", { fixtures, clients: 2, rounds: 2 });
  assert.deepEqual([...new Set(result.samples.map(s => s.variant))], ["before", "wasm"]);
  assert.equal(result.samples.length, 32);
  assert.ok(result.samples.every(s => s.ok && s.first === (s.phase === "initial")));
});

test("analytics weights only successful samples with an unambiguous response", () => {
  const input = { label: "one", expected: "雪", status: 200 };
  const sample = { responseBodyBytes: "3", httpResponseStatus: 200, status: "success", cpuTimeUs: 10, sampleInterval: "1" };
  const rows = [sample, { ...sample, sampleInterval: "3", cpuTimeUs: 30 },
    { ...sample, status: "canceled" }, { ...sample, httpResponseStatus: 400 }];
  assert.deepEqual(sampledCpu(rows, [input]), [{ label: "one", count: 2, meanUs: 25, p50Us: 30, p95Us: 30 }]);
  const uneven = [sample, { ...sample, cpuTimeUs: 50, sampleInterval: "2" }, { ...sample, cpuTimeUs: 20, sampleInterval: "17" }];
  assert.deepEqual(sampledCpu(uneven, [input]), [{ label: "one", count: 3, meanUs: 22.5, p50Us: 20, p95Us: 50 }]);
  assert.throws(() => sampledCpu([{ ...sample, cpuTimeUs: -1 }], [input]), /Invalid CPU/);
  assert.deepEqual(sampledCpu(rows, [input, { ...input, expected: "abc" }]), []);
  assert.deepEqual(sampledCpu(rows, [{ ...input, expected: "x" }]), []);
  assert.throws(() => sampledCpu([{ ...sample, sampleInterval: "0" }], [input]), /Invalid/);
});

test("hybrid staging rotates through all six orders and checks exact JSON", async t => {
  const fixtures = selectInputs(["--hybrid"]);
  assert.deepEqual(fixtures.map(f => Buffer.byteLength(f.body)), [16384, ...Array(5).fill(1048576)]);
  const endpoints = { hono: "https://hono", akashi: "https://akashi", hybrid: "https://hybrid" };
  assert.deepEqual(variants(endpoints), selectedVariants(["--hybrid"]));
  assert.throws(() => variants({ ...endpoints, before: "" }), /complete/);
  assert.throws(() => variants({ hono: "", hybrid: "" }), /complete/);
  const app = gate(honoStats);
  t.mock.method(globalThis, "fetch", (url, init) => {
    const req = new Request(url, init);
    req.headers.set("Content-Length", Buffer.byteLength(init.body));
    return app.fetch(req, { STAGE_KEY: "test" });
  });
  const run = await measure(endpoints, "test", { clients: 1, fixtures });
  const { samples, rounds } = run;
  assert.equal(rounds, 6);
  assert.ok(samples.every(s => s.ok));
  for (const { label } of fixtures) {
    const timed = samples.filter(s => s.phase === "timed" && s.label === label);
    const orders = Map.groupBy(timed, s => s.index);
    assert.equal(new Set([...orders.values()].map(rows => rows.map(s => s.variant).join())).size, 6);
  }

  // Simulate the invocation fields added by the remote collector.
  for (const sample of samples) Object.assign(sample, { cpu: 1, wall: 2, outcome: "ok" });
  const report = () => execFileSync(process.execPath, ["bench/staging/report.js", "--hybrid", "-"], {
    input: JSON.stringify(run), stdio: "pipe", encoding: "utf8",
  });
  const output = report();
  assert.match(output, /mixed hybrid .*mean CPU 1.00/);
  assert.match(output, /all 1 MiB mean CPU ms 1.000 1.000 1.000/);
  const last = samples.pop();
  assert.throws(report, /Incomplete or duplicate/);
  samples.push(samples.at(-1));
  assert.throws(report, /Incomplete or duplicate/);
  samples[samples.length - 1] = { ...last, label: "wrong" };
  assert.throws(report, /Incomplete sample group/);
});

test("runtime staging pairs JSON, text, and RGBA by unique response length", async () => {
  const { default: app } = await import("../bench/staging/runtime-hono.js");
  const fixtures = selectInputs(["--runtime"]);
  assert.deepEqual(selectInputs(["--fusion"]), fixtures);
  assert.deepEqual(selectInputs(["--handoff"]), fixtures);
  assert.deepEqual(variants({ double: "", quad: "", single: "" }), selectedVariants(["--handoff"]));
  assert.throws(() => variants({ single: "", quad: "" }), /complete/);
  assert.throws(() => variants({ single: "", double: "", quad: "", wasm: "" }), /complete/);
  assert.deepEqual(variants({ split: "", fused: "" }), selectedVariants(["--fusion"]));
  assert.throws(() => variants({ wasm: "", fused: "" }), /complete/);
  assert.deepEqual(variants({ hono: "", standard: "", wasm: "" }), selectedVariants(["--runtime"]));
  assert.equal(new Set(fixtures.map(f => Buffer.byteLength(f.expected))).size, 6);
  for (const f of fixtures) {
    assert.equal(Buffer.byteLength(f.body), f.label.endsWith("1MiB") ? 1048576 : 16384);
    const response = await app.request(f.path, { method: "POST", body: f.body });
    assert.equal(response.status, f.status);
    assert.equal(await response.text(), f.expected);
  }
});

test("read width reports keep concurrency groups separate and pool only large requests", () => {
  const samples = [];
  const cases = selectInputs(["--handoff"]);
  for (const [i, variant] of selectedVariants(["--handoff"]).entries()) {
    for (const [index, { label, body }] of cases.entries()) {
      const cpu = Buffer.byteLength(body) === 1048576 ? i + 1 : 99;
      samples.push({ variant, label, index, cpu, wall: 5, ms: 10, phase: "timed", ok: true, outcome: "ok" });
    }
  }
  const output = execFileSync(process.execPath, ["bench/staging/report.js", "--handoff", "-"], {
    input: JSON.stringify({ clients: 1, rounds: 1, samples }), encoding: "utf8",
  });
  assert.match(output, /double 1 MiB client ms 10\/10 mean wall ms 5.000 mean CPU ms 2.000/);
  assert.match(output, /all 1 MiB mean CPU ms 1.000 2.000 3.000/);
});

test("isolate memory uses weighted nearest ranks and rejects invalid samples", () => {
  const row = (memoryUsageBytes, sampleInterval) => ({ memoryUsageBytes, sampleInterval });
  assert.deepEqual(memoryPercentiles([row(30, 1), row(10, "18"), row(20, 1)]), [10, 20]);
  assert.deepEqual(memoryPercentiles([row(10, 1), row(20, 19)]), [20, 20]);
  for (const rows of [[], [row(-1, 1)], [row(NaN, 1)], [row(10, 0)]]) {
    assert.throws(() => memoryPercentiles(rows), /Invalid/);
  }
  const input = { label: "one", expected: "x", status: 200 };
  const bad = { status: "success", responseBodyBytes: 1, httpResponseStatus: 200, sampleInterval: 1 };
  assert.throws(() => sampledCpu([bad], [input]), /Invalid CPU/);
});

test("Analytics samples require a unique client run at UTC second precision", () => {
  const rows = ["00", "03"].map(second => ({ timestamp: "1970-01-01 00:00:" + second }));
  const runs = [{ clients: 4, started: 500, ended: 2700 }, { clients: 8, started: 3200, ended: 4100 }];
  const groups = samplesByRun(rows, runs);
  assert.deepEqual(groups.map(r => [r.clients, r.group]), [[4, [rows[0]]], [8, [rows[1]]]]);
  assert.throws(() => samplesByRun(rows, runs.slice(0, 1)), /Ambiguous/);
  assert.throws(() => samplesByRun(rows, [...runs, runs[0]]), /Ambiguous/);
});

test("adaptive staging records selected widths and rejects missing or inconsistent decisions", async t => {
  const fixtures = selectInputs(["--adaptive"]);
  const endpoints = { single: "https://single", double: "https://double", adaptive: "https://adaptive" };
  assert.deepEqual(variants(endpoints), selectedVariants(["--adaptive"]));
  assert.throws(() => variants({ ...endpoints, quad: "" }), /complete/);
  let missing = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const large = Buffer.byteLength(init.body) === 1048576;
    const input = fixtures.find(f => f.path === url.pathname && Buffer.byteLength(f.body) === Buffer.byteLength(init.body));
    const width = url.hostname === "double" || (url.hostname === "adaptive" && large) ? 2 : 1;
    const response = new Response(input.expected, { headers: { "X-Stage-First": "0" } });
    if (!missing) response.headers.set("X-Stage-Width", String(width));
    return response;
  });
  const run = await measure(endpoints, "test", { fixtures, clients: 1, rounds: 1 });
  for (const sample of run.samples) Object.assign(sample, { cpu: 1, wall: 2, outcome: "ok" });
  const report = () => execFileSync(process.execPath, ["bench/staging/report.js", "--adaptive", "-"], {
    input: JSON.stringify(run), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"],
  });
  assert.match(report(), /stats-1MiB adaptive double 1 of 1/);
  assert.match(report(), /words-16KiB adaptive double 0 of 1/);
  run.samples.find(s => s.variant === "adaptive" && s.label === "stats-16KiB").width = 2;
  assert.throws(report, /Unexpected read width/);
  missing = true;
  await assert.rejects(measure(endpoints, "test", { fixtures }), /single stats-16KiB/);
});

test("paced staging waits once per large burst and preserves the number of lanes", async t => {
  const waits = [];
  const timeouts = [];
  t.mock.method(globalThis, "setTimeout", (callback, ms) => { waits.push(ms); callback(); });
  t.mock.method(AbortSignal, "timeout", ms => { timeouts.push(ms); return new AbortController().signal; });
  t.mock.method(globalThis, "fetch", async () => new Response("ok", { headers: { "X-Stage-First": "0" } }));
  const fixtures = [16, 1048576].map(size => ({
    label: String(size), path: "/", body: "x".repeat(size), status: 200, expected: "ok",
  }));
  const result = await measure({ hono: "https://hono", wasm: "https://wasm" }, "test",
    { clients: 8, rounds: 2, paced: true, fixtures });
  assert.equal(result.paced, true);
  assert.deepEqual(waits, [500, 500, 500, 500]);
  assert.equal(result.samples.filter(s => s.phase === "timed").length, 64);
  assert.equal(timeouts.length, 70);
  assert.ok(timeouts.every(ms => ms === 75000));
});

test("pixel staging pairs both image sizes with scalar Wasm, SIMD, and packed JS", async () => {
  const { default: packed } = await import("../bench/staging/packed.js");
  const names = selectedVariants(["--pixels"]);
  const cases = selectInputs(["--pixels"]);
  assert.deepEqual(names, ["packed", "scalar", "simd"]);
  assert.deepEqual(variants({ simd: "", packed: "", scalar: "" }), names);
  assert.throws(() => variants({ simd: "", packed: "" }), /complete/);
  assert.throws(() => variants({ simd: "", packed: "", scalar: "", wasm: "" }), /complete/);
  assert.deepEqual(cases.map(input => input.label), ["rgba-16KiB", "rgba-1MiB"]);
  assert.notEqual(cases[0].expected.length, cases[1].expected.length);
  for (const input of cases) {
    const reply = await packed.request(input.path, { method: "POST", body: input.body,
      headers: { "Content-Length": String(input.body.length) } });
    assert.equal(reply.status, 200);
    assert.equal(await reply.text(), input.expected);
  }
  checkImageReport("--pixels");
});

test("transport staging keeps the three dispatch controls and the paired RGBA fixtures", () => {
  const names = selectedVariants(["--transport"]);
  assert.deepEqual(names, ["hono", "direct", "aligned"]);
  assert.deepEqual(variants({ direct: "", aligned: "", hono: "" }), names);
  assert.throws(() => variants({ direct: "", aligned: "" }), /complete/);
  assert.throws(() => variants({ direct: "", aligned: "", hono: "", simd: "" }), /complete/);
  assert.deepEqual(selectInputs(["--transport"]), selectInputs(["--pixels"]));
  checkImageReport("--transport");
  const input = selectInputs(["--transport"]).find(f => f.label === "rgba-1MiB");
  const rows = names.flatMap(variant => [0, 200].map(startupCpuTimeUs => ({
    variant, startupCpuTimeUs, cpuTimeUs: startupCpuTimeUs ? 400 : 100, sampleInterval: 1,
    responseBodyBytes: input.expected.length, httpResponseStatus: 200, status: "success", memoryUsageBytes: 65536,
  })));
  const output = execFileSync(process.execPath, ["bench/staging/report.js", "--transport", "-"], {
    input: JSON.stringify(rows), encoding: "utf8",
  });
  assert.match(output, /hono rgba-1MiB 2 samples, weighted mean CPU us 250.0/);
  assert.match(output, /hono zero startup rgba-1MiB 1 samples, weighted mean CPU us 100.0/);
});

function checkImageReport(flag) {
  const names = selectedVariants([flag]);
  const cases = selectInputs([flag]);
  const samples = names.flatMap((variant, i) => cases.map(({ label }, index) => ({
    variant, label, index, cpu: index ? i + 1 : 99, wall: 5, ms: 10,
    phase: "timed", ok: true, outcome: "ok",
  })));
  const output = execFileSync(process.execPath, ["bench/staging/report.js", flag, "-"], {
    input: JSON.stringify({ clients: 1, rounds: 1, samples }), encoding: "utf8",
  });
  assert.match(output, /rgba-1MiB 1 MiB mean CPU ms 1.000 2.000 3.000/);
}

test("body staging verifies the reader for every size and route", async t => {
  const module = new WebAssembly.Module(readFileSync("build/fused-hybrid.wasm"));
  const endpoints = { stream: "https://stream", buffered: "https://buffered" };
  const apps = { stream: gate(bodyWorker(module, false)), buffered: gate(bodyWorker(module, true)) };
  const fixtures = selectInputs(["--bodies"]);
  assert.deepEqual(variants(endpoints), selectedVariants(["--bodies"]));
  assert.throws(() => variants({ buffered: "" }), /complete/);
  assert.equal(new Set(fixtures.map(f => Buffer.byteLength(f.expected))).size, 9);
  let omit = false;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const req = new Request(url, init);
    req.headers.set("Content-Length", Buffer.byteLength(init.body));
    const response = await apps[url.hostname].fetch(req, { STAGE_KEY: "test" });
    if (omit) response.headers.delete("X-Stage-Read");
    return response;
  });
  const run = await measure(endpoints, "test", { fixtures, clients: 1 });
  assert.equal(run.rounds, 4);
  assert.equal(run.samples.length, 92);
  assert.equal(run.samples.filter(s => s.read === "buffer").length, 31);
  assert.ok(run.samples.every(s => s.ok));
  for (const sample of run.samples) Object.assign(sample, { outcome: "ok", cpu: 1, wall: 2 });
  const report = () => execFileSync(process.execPath, ["bench/staging/report.js", "--bodies", "-"], {
    input: JSON.stringify(run), encoding: "utf8", stdio: "pipe",
  });
  assert.match(report(), /all 1 MiB mean CPU ms 1.000 1.000/);
  run.samples.at(-1).read = "buffer";
  assert.throws(report, /Unexpected body reader/);
  omit = true;
  await assert.rejects(measure(endpoints, "test", { fixtures }), /returned 200/);
});
