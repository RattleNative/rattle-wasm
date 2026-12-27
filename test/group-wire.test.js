import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import js from "../bench/groups/jswire.js";
import { caseWorker } from "../bench/groups/ordered-probe.js";
import { readWire, wireCases } from "../bench/groups/wire.js";
import { encodeRows, wireInputs } from "../bench/groups/wire-inputs.js";
import { compactRoutes } from "../examples/groups/compact.js";
import { groupWindow, GroupReadSpare } from "../examples/groups/http.js";

const module = new WebAssembly.Module(readFileSync("build/groups-wire.wasm"));
const api = new WebAssembly.Instance(module).exports;
const wasm = caseWorker(compactRoutes(api, ["auto16", "binary"], new GroupReadSpare(), readWire), wireCases);
const fixtures = wireInputs();
const row = { cached: false, status: 200, duration_ms: 10 };

function request(input, body = input.body) {
  return new Request("https://example.org" + input.path, { method: "POST", body, duplex: "half" });
}

function fragmented(bytes) {
  let start = 0;
  return new ReadableStream({
    pull(controller) {
      if (start >= bytes.length) return controller.close();
      const end = start + (start < 9 ? 1 : 4003);
      controller.enqueue(bytes.subarray(start, end));
      start = end;
    },
  });
}

test("binary producers check field types and ranges before packing", () => {
  assert.deepEqual([...encodeRows([row], "binary")], [200, 0, 0, 0, 10, 0, 0, 0]);
  for (const invalid of [{ cached: 0 }, { status: 1.5 }, { duration_ms: NaN }]) {
    assert.throws(() => encodeRows([{ ...row, ...invalid }], "binary"), TypeError);
  }
  for (const invalid of [{ status: -1 }, { status: 65536 }, { duration_ms: -1 }, { duration_ms: 2 ** 32 }]) {
    assert.throws(() => encodeRows([{ ...row, ...invalid }], "binary"), RangeError);
  }
  assert.throws(() => wireInputs(Array(100000).fill(row)), /padding/);
});

test("the gzip reader preserves reducer failures", async () => {
  const error = new Error("reducer");
  await assert.rejects(readWire(request(fixtures[1]), () => { throw error; }), e => e === error);
});

for (const [name, worker] of Object.entries({ js, wasm })) {
  test(name + " matches the independent report across concurrent fragmented uploads", async () => {
    const edges = [];
    for (const status of [199, 200, 299, 300, 65535]) {
      for (const duration_ms of [0, 9, 10, 159, 160, 0xffffffff]) {
        for (const cached of [true, false]) edges.push({ status, duration_ms, cached });
      }
    }
    const inputs = [...fixtures, ...wireInputs(edges), ...wireInputs([])];
    await Promise.all(inputs.map(async input => {
      const res = await worker.fetch(request(input, fragmented(input.body)));
      assert.equal(res.status, 200);
      assert.equal(await res.text(), input.expected);
    }));
    assert.equal((await worker.fetch(request({ path: "/binary?case=gzip" }, null))).status, 404);
  });

  test(name + " rejects partial records and ignores nonzero flags without leaking totals", async () => {
    const input = fixtures[2];
    for (let n = 1; n < 8; n++) {
      const body = input.body.subarray(0, groupWindow + n);
      assert.equal((await worker.fetch(request(input, body))).status, 400);
    }
    const bytes = encodeRows([row, row, row], "binary");
    bytes[2] = 2;
    bytes[11] = 1;
    const expected = wireInputs([row, ...Array(2).fill({ ...row, cached: true })])[2];
    assert.equal(await (await worker.fetch(request(input, bytes))).text(), expected.expected);
  });

  test(name + " caps inflated bytes, handles missing LF, and rejects invalid gzip", async () => {
    const input = wireInputs([row])[1];
    for (const body of [null, Buffer.from("bad"), input.body.subarray(0, -4)]) {
      assert.equal((await worker.fetch(request(input, body))).status, 400);
    }
    const full = "{}".padEnd(1023) + "\n";
    for (const text of ["x".repeat(groupWindow), full.repeat(1024) + "x", full.repeat(1056)]) {
      assert.equal((await worker.fetch(request(input, gzipSync(text)))).status, 413);
    }
    const res = await worker.fetch(request(input, gzipSync(full.repeat(1024))));
    assert.equal((await res.json()).records, 1024);
    const last = await worker.fetch(request(input, gzipSync(JSON.stringify(row))));
    assert.equal(await last.text(), input.expected);
  });
}

test("pooled uploads balance all six orders, both Workers, and every lane", async t => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { measureUpload } = await import("../bench/staging/upload.js");
  const { selectInputs } = await import("../bench/staging/stats.js");
  const { selectedVariants, variants } = await import("../bench/staging/variants.js");
  const args = ["--group-wire"];
  const targets = {};
  const small = wireInputs([row]);
  assert.deepEqual(selectInputs(args), fixtures);
  for (const variant of selectedVariants(args)) {
    const server = createServer(async (req, res) => {
      const input = small.find(f => req.url.startsWith(f.path + "&sample="));
      assert.equal(req.headers["content-type"], input.type);
      const body = [];
      for await (const part of req) body.push(part);
      assert.deepEqual(Buffer.concat(body), input.body);
      res.setHeader("X-Stage-First", "0");
      res.end(input.expected);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    targets[variant] = "http://127.0.0.1:" + server.address().port;
  }
  assert.deepEqual(variants(targets), ["jswire", "wasmwire"]);
  await assert.rejects(measureUpload(targets, "local", { clients: 2, fixtures: small.slice(1) }), /wire fixtures/);
  const { samples } = await measureUpload(targets, "local", { clients: 2, fixtures: small });
  assert.equal(samples.length, 84);
  const timed = samples.filter(s => s.phase === "timed");
  assert.ok(timed.every(s => s.reused && s.ok && s.mode === "pooled"));
  for (const name of variants(targets)) {
    for (const lane of [0, 1]) {
      const rows = timed.filter(s => s.variant === name && s.lane === lane);
      const permutations = new Set();
      for (let r = 0; r < 6; r++) {
        const round = rows.filter(s => s.round === r);
        assert.ok(round.every(s => s.position === (r + Number(name === "wasmwire")) % 2));
        assert.deepEqual(round.map(s => s.label).sort(), ["binary", "gzip", "jsonl"]);
        permutations.add(round.map(s => s.label).join());
      }
      assert.equal(permutations.size, 6);
    }
  }
});
