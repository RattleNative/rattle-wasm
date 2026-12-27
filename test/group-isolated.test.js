import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import jsbins from "../bench/groups/jsbins.js";
import { compactWorker } from "../examples/groups/compact.js";
import { measure } from "../bench/staging/client.js";
import { gate } from "../bench/staging/gate.js";
import { selectInputs } from "../bench/staging/stats.js";
import { selectedVariants, variants } from "../bench/staging/variants.js";

const args = ["--group-isolated"];
const endpoints = { jsbins: "https://jsbins", wasmbins: "https://wasmbins" };
const fixtures = selectInputs(args);

test("isolated bins use distinct natural response sizes and both deployments", async () => {
  assert.deepEqual(variants(endpoints), selectedVariants(args));
  assert.throws(() => variants({ jsbins: "" }), /complete/);
  assert.throws(() => variants({ ...endpoints, hono: "" }), /complete/);
  assert.deepEqual(fixtures.map(f => f.body.length / 1024), [16, 256, 256, 1024]);
  assert.equal(fixtures[1].body, fixtures[2].body);
  assert.equal(new Set(fixtures.map(f => Buffer.byteLength(f.expected))).size, 4);
  await assert.rejects(measure(endpoints, "test", { fixtures: fixtures.slice(1) }), /four isolated/);
});

test("each isolated workload gets identical responses, balanced positions and both request orders", async t => {
  const module = new WebAssembly.Module(readFileSync("build/groups-isolated.wasm"));
  const names = ["auto8", "auto16"];
  assert.deepEqual(WebAssembly.Module.exports(module).map(e => e.name).sort(), [
    "memory", "__input_base", "akashi::group_output::encode",
    ...names.flatMap(name => ["akashi::" + name + "::ranges", "akashi::" + name + "::aggregate"]),
  ].sort());
  const apps = { jsbins: gate(jsbins), wasmbins: gate(compactWorker(module, names, { reuseReads: true })) };
  t.mock.method(globalThis, "fetch", (url, init) => {
    const request = new Request(url, init);
    request.headers.set("Content-Length", Buffer.byteLength(init.body));
    return apps[url.hostname].fetch(request, { STAGE_KEY: "test" });
  });
  const run = await measure(endpoints, "test", { clients: 1, fixtures });
  assert.equal(run.rounds, 4);
  assert.equal(run.samples.length, 42);
  assert.ok(run.samples.every(s => s.ok && s.first === (s.phase === "initial")));
  const timed = run.samples.filter(s => s.phase === "timed");
  for (const { label } of fixtures) {
    const positions = [];
    const first = [];
    for (let i = 0; i < timed.length; i += 2) {
      const pair = timed.slice(i, i + 2);
      if (pair[0].label !== label) continue;
      assert.equal(pair[1].label, label);
      assert.equal(pair[0].index, pair[1].index);
      assert.notEqual(pair[0].variant, pair[1].variant);
      positions.push(i / 2 % 4);
      first.push(pair[0].variant);
    }
    assert.deepEqual(positions.sort(), [0, 1, 2, 3]);
    assert.deepEqual(first, ["jsbins", "wasmbins", "wasmbins", "jsbins"]);
  }
});

test("resource samples keep startup and GC observations distinct from weighted statistics", async () => {
  const { sampledResources } = await import("../bench/staging/sampled.js");
  const row = { startupCpuTimeUs: 0, gcTimeUs: 0, fullGcCount: 0, memoryUsageBytes: 1000,
    wasmMemoryBytes: 0, sampleInterval: "4" };
  assert.equal(sampledResources([row]).startupUs, null);
  const gc = { ...row, gcTimeUs: 120, fullGcCount: 2, memoryUsageBytes: 2000,
    startupCpuTimeUs: 15, wasmMemoryBytes: 65536, sampleInterval: "1" };
  assert.deepEqual(sampledResources([row, gc, { ...gc, startupCpuTimeUs: 25, fullGcCount: 0 }]), {
    count: 3, starts: 2, startupUs: [15, 25], memoryBytes: [1000, 2000], wasmBytes: [0, 65536],
    withGc: 2, fullGc: 2, meanGcUs: 40, gcUs: [0, 120],
  });
  assert.throws(() => sampledResources([]), /Missing/);
  for (const field of ["startupCpuTimeUs", "gcTimeUs", "fullGcCount", "wasmMemoryBytes"]) {
    assert.throws(() => sampledResources([{ ...row, [field]: -1 }]), /Invalid resource/);
    assert.throws(() => sampledResources([{ ...row, [field]: undefined }]), /Invalid resource/);
  }
});

test("upload timing pairs identical bytes, rotates modes and observes real socket reuse", async t => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { measureUpload, modes } = await import("../bench/staging/upload.js");
  const targets = {};
  const seen = new Map();
  let mismatch = false;
  for (const name of Object.keys(endpoints)) {
    const sockets = new WeakSet();
    const server = createServer(async (req, res) => {
      const id = Number(new URL(req.url, "http://local").searchParams.get("sample"));
      const length = Number(req.headers["content-length"]);
      const input = fixtures.find(f => f.body.length === length);
      seen.set(id, { variant: name, reused: sockets.has(req.socket) });
      sockets.add(req.socket);
      const chunks = [];
      for await (const data of req) chunks.push(data);
      if (!input || Buffer.concat(chunks).toString() !== input.body || req.headers["x-stage-key"] !== "local") {
        res.writeHead(400).end();
        return;
      }
      res.writeHead(200, { "X-Stage-First": "0", "cf-ray": "sample-DFW" });
      res.end(mismatch ? "invalid" : input.expected);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => { server.close(); server.closeAllConnections(); });
    targets[name] = "http://127.0.0.1:" + server.address().port;
  }
  const options = { clients: 4, fixtures };
  await assert.rejects(measureUpload(targets, "local", { ...options, fixtures: fixtures.slice(1) }), /isolated/);
  const run = await measureUpload(targets, "local", options);
  const { samples } = run;
  assert.equal(samples.length, 144);
  const { validate, durations, pairs } = await import("../bench/groups/upload-stats.js");
  const joined = { ...run, samples: samples.map(s => ({ ...s, outcome: "ok", wall: 1, cpu: 0 })) };
  validate(joined);
  const last = joined.samples.at(-1);
  for (const change of [{ sentMs: -1 }, { sentMs: last.ms + 1 }, { outcome: "error" },
    { index: 0 }, { lane: 0 }, { position: 0 }, { mode: "wrong" }]) {
    assert.throws(() => validate({ ...joined, samples: joined.samples.with(-1, { ...last, ...change }) }));
  }
  const d = durations(last);
  assert.ok(Math.abs(d.ready + d.write + d.wait + d.drain - d.total) < 1e-6);
  assert.deepEqual(pairs([joined], "pooled").map(pair => pair.map(rows => rows.length)),
    [[4, 4], [4, 4], [4, 4], [4, 4]]);
  assert.equal(seen.size, samples.length);
  for (const s of samples) {
    assert.deepEqual(seen.get(s.index), { variant: s.variant, reused: s.reused });
    assert.ok(s.readyMs >= 0 && s.sentMs >= s.readyMs && s.headersMs >= s.sentMs && s.ms >= s.headersMs);
    assert.ok(s.ok && s.colo === "DFW" && s.ray === "sample");
    if (s.mode === "fresh") assert.equal(s.reused, false);
  }
  const timed = samples.filter(s => s.phase === "timed");
  for (const mode of modes) {
    const rows = timed.filter(s => s.mode === mode);
    assert.equal(rows.length, 32);
    if (mode !== "fresh") assert.ok(rows.some(s => s.reused));
    assert.equal(rows.filter(s => s.position === 0 && s.variant === "jsbins").length, 8);
    assert.equal(new Set(rows.map(s => Math.floor((s.index - 16) / 8) % 4)).size, 4);
  }
  mismatch = true;
  await assert.rejects(measureUpload(targets, "local", options), /Unexpected response/);
});

test("both reducers consume the same complete windows before the next BYOB read", async () => {
  const { transferReader } = await import("./transfer-reader.js");
  const { groupRoutes, groupWindow, GroupReadSpare } = await import("../examples/groups/http.js");
  const { compactRoutes } = await import("../examples/groups/compact.js");
  const { report } = await import("../bench/groups/js-report.js");
  const { path, body, expected } = fixtures.at(-1);
  const js = report(16, true);
  const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync("build/groups-isolated.wasm"))).exports;
  const wasmCall = "akashi::auto16::aggregate";
  const trace = async make => {
    const reader = transferReader(Buffer.from(body));
    const calls = [];
    const app = make(size => calls.push([reader.reads.length, size]));
    const request = new Request("https://local" + path, {
      method: "POST", headers: { "Content-Length": String(body.length) },
    });
    Object.defineProperty(request, "body", { value: reader });
    const res = await app.fetch(request);
    assert.equal(await res.text(), expected);
    assert.ok(reader.released && !reader.canceled);
    assert.deepEqual(calls.slice(0, 4), Array(4).fill([1, groupWindow]));
    assert.equal(calls[4][0], 2);
    assert.equal(calls.reduce((sum, [, size]) => sum + size, 0), body.length);
    return { reads: reader.reads, calls };
  };
  const jsTrace = await trace(record => groupRoutes([["auto16", {
    ranges: js.ranges, reduce(bytes, totals) {
      record(bytes.length);
      return js.reduce(bytes, totals);
    },
  }]], new GroupReadSpare()));
  const wasmTrace = await trace(record => compactRoutes({
    ...api,
    [wasmCall](base, descriptor) {
      record(new DataView(api.memory.buffer).getUint32(descriptor + 8, true));
      api[wasmCall](base, descriptor);
    },
  }, ["auto16"], new GroupReadSpare()));
  assert.deepEqual(wasmTrace, jsTrace);
});
