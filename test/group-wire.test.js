import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import js from "../bench/groups/jswire.js";
import { caseWorker } from "../bench/groups/ordered-probe.js";
import { readWire, allWireCases, checkedCompact } from "../bench/groups/wire.js";
import { encodeRows, wireInputs, compactInputs, wireRows } from "../bench/groups/wire-inputs.js";
import { compactRoutes } from "../examples/groups/compact.js";
import { groupWindow, GroupReadSpare } from "../examples/groups/http.js";

const module = new WebAssembly.Module(readFileSync("build/groups-wire.wasm"));
const api = new WebAssembly.Instance(module).exports;
const wasm = caseWorker(compactRoutes(checkedCompact(api), ["auto16", "binary", "compact"],
  new GroupReadSpare(), readWire), allWireCases);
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

for (const format of ["binary", "compact"]) test(format + " producers check field types and ranges before packing", () => {
  assert.deepEqual([...encodeRows([row], format)], format === "binary" ? [200, 0, 0, 0, 10, 0, 0, 0] : [200, 0, 20, 0]);
  for (const invalid of [{ cached: 0 }, { status: 1.5 }, { duration_ms: NaN }]) {
    assert.throws(() => encodeRows([{ ...row, ...invalid }], format), TypeError);
  }
  for (const invalid of [{ status: -1 }, { status: 65536 }, { duration_ms: -1 }, { duration_ms: 2 ** 32 }]) {
    assert.throws(() => encodeRows([{ ...row, ...invalid }], format), RangeError);
  }
});

test("reports must fit the staging response padding", () => {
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
    const inputs = [...compactInputs(), ...wireInputs(edges, 0, 4), ...wireInputs([], 0, 4)];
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

test("compact records preserve all fields independently of the group predicates", () => {
  const edges = [0, 1, 16383, 16384, 16385, 32768, 0x80000000, 0xffffffff].map((duration_ms, i) => ({
    duration_ms, status: i % 2 ? 65535 : 0, cached: i % 3 === 0,
  }));
  const rows = [...edges, ...wireRows(), ...wireRows(true)];
  const bytes = encodeRows(rows, "compact");
  let offset = 0;
  for (const expected of rows) {
    const header = bytes.readUInt32LE(offset);
    offset += 4;
    let duration_ms = (header >>> 17) & 16383;
    if (header >>> 31) {
      const high = bytes.readUInt32LE(offset);
      assert.ok(high > 0 && high < 2 ** 18);
      duration_ms += high * 16384;
      offset += 4;
    }
    assert.deepEqual({ duration_ms, status: header & 65535, cached: Boolean(header & 65536) }, expected);
  }
  assert.equal(offset, bytes.length);
  assert.equal(offset, 4 * (rows.length + rows.filter(r => r.duration_ms >= 16384).length));
});

for (const [name, worker] of Object.entries({ js, wasm })) {
  test(name + " carries a split extension once and rejects incomplete or noncanonical values", async () => {
    const prefix = Array(groupWindow / 4 - 1).fill(row);
    const large = { ...row, duration_ms: 16384 };
    const [input] = wireInputs([...prefix, large, row], 3, 1);
    for (let partial = 1; partial <= 7; partial++) {
      const bytes = input.body.subarray(0, groupWindow - 4 + partial);
      assert.equal((await worker.fetch(request(input, fragmented(bytes)))).status, 400);
    }
    for (const high of [0, 0x40000, 0xffffffff]) {
      const bytes = Buffer.from(input.body);
      bytes.writeUInt32LE(high, groupWindow);
      assert.equal((await worker.fetch(request(input, bytes))).status, 400);
    }
    const valid = await worker.fetch(request(input, fragmented(input.body)));
    assert.equal(await valid.text(), input.expected);
  });
}

test("compact uploads separate warm-up responses and balance format positions", async t => {
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { measureUpload } = await import("../bench/staging/upload.js");
  const { selectInputs } = await import("../bench/staging/stats.js");
  assert.deepEqual(selectInputs(["--group-wire", "--compact"]), compactInputs());
  const small = [...wireInputs([row], 0, 4), ...wireInputs([{ ...row, duration_ms: 65536 }], 4, 4)];
  const sizes = new Set();
  const server = createServer(async (req, res) => {
    const body = [];
    for await (const chunk of req) body.push(chunk);
    const response = await js.fetch(new Request("http://localhost" + req.url, {
      method: "POST", body: Buffer.concat(body),
    }));
    const text = await response.text();
    sizes.add(text.length);
    res.setHeader("X-Stage-First", "0");
    res.end(text);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.address().port;
  const { samples } = await measureUpload({ jswire: url, wasmwire: url }, "local", { clients: 2, fixtures: small });
  assert.equal(samples.length, 160);
  assert.equal(sizes.size, 16);
  for (const variant of ["jswire", "wasmwire"]) {
    for (const suffix of ["", "-long"]) {
      const positions = Array.from({ length: 4 }, () => new Set());
      for (let round = 0; round < 4; round++) {
        const group = samples.filter(s => s.round === round && s.variant === variant && s.lane === 0 &&
          s.label.endsWith("-long") === Boolean(suffix));
        assert.equal(group.length, 4);
        for (const [i, sample] of group.entries()) {
          assert.equal(sample.position, (round + Number(variant === "wasmwire")) % 2);
          positions[i].add(sample.label);
        }
      }
      assert.ok(positions.every(p => p.size === 4));
    }
  }
});

test("compact reducers agree with an independent decoder for valid and malformed windows", () => {
  function reducer(file, names) {
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync("build/groups-" + file + ".wasm"))).exports;
    const base = api.__input_base.value;
    const descriptor = new Uint32Array(api.memory.buffer, base + 544, 4);
    const result = new BigUint64Array(api.memory.buffer, base, 65);
    const input = new Uint8Array(api.memory.buffer, base + 576, groupWindow);
    const calls = names.map(name => api["akashi::" + name + "::aggregate"]);
    return (bytes, answer) => {
      descriptor.set([input.byteOffset, 0, bytes.length, 0]);
      input.set(bytes);
      for (const call of calls) {
        call(base, base + 544);
        if (answer) assert.deepEqual([...result], answer);
        else assert.equal(result[0], 0xffffffffffffffffn);
        assert.ok(bytes.equals(input.subarray(0, bytes.length)));
      }
      assert.equal(api.memory.buffer.byteLength, 65536);
    };
  }
  const controls = reducer("lookahead", ["compact", "lookahead"]);
  const histogram = reducer("histogram", ["lookahead", "histogram"]);
  function reference(bytes) {
    if (bytes.length % 4) return null;
    const records = [];
    for (let i = 0; i < bytes.length; i += 4) {
      const status = bytes.readUInt16LE(i);
      const packed = bytes.readUInt16LE(i + 2);
      let duration_ms = (packed >> 1) & 16383;
      if (packed & 32768) {
        i += 4;
        if (i >= bytes.length) return null;
        const high = bytes.readUInt32LE(i);
        if (high < 1 || high >= 262144) return null;
        duration_ms += high * 16384;
      }
      records.push({ status, cached: !!(packed & 1), duration_ms });
    }
    const report = JSON.parse(wireInputs(records, 3, 1)[0].expected);
    return [records.length, ...report.groups.flatMap(g => [g.count, g.sum, g.min ?? 0, g.max ?? 0])].map(BigInt);
  }
  function check(bytes) {
    const answer = reference(bytes);
    controls(bytes, answer);
    histogram(bytes, answer);
  }
  // Exercise the entire histogram, the discarded counter, and a full
  // window of identical values before returning to empty and short inputs.
  const edges = [];
  for (const status of [0, 199, 200, 299, 300, 65535]) {
    for (let duration_ms = 0; duration_ms <= 160; duration_ms++) {
      for (const cached of [true, false]) edges.push({ cached, status, duration_ms });
    }
  }
  check(encodeRows(edges, "compact"));
  for (const duration_ms of [159, 160, 0]) {
    check(encodeRows(Array(groupWindow / 4).fill({ ...row, duration_ms }), "compact"));
  }
  for (const long of [false, true]) check(encodeRows(wireRows(long).slice(0, 4000), "compact"));
  const bytes = encodeRows([row, { ...row, duration_ms: 16384 }, { ...row, duration_ms: 0xffffffff },
    { ...row, duration_ms: 0 }, { ...row, duration_ms: 159 }], "compact");
  for (let n = 0; n <= bytes.length; n++) check(bytes.subarray(0, n));
  for (let i = 0; i < bytes.length; i++) {
    const changed = Buffer.from(bytes);
    for (let value = 0; value < 256; value++) {
      changed[i] = value;
      check(changed);
    }
  }
});

test("decoder staging reuses identical compact bodies and checks both extension paths", async () => {
  const { decoderWorker } = await import("../bench/groups/lookahead-probe.js");
  const { selectInputs } = await import("../bench/staging/stats.js");
  const { selectedVariants } = await import("../bench/staging/variants.js");
  const args = ["--group-lookahead"];
  assert.deepEqual(selectedVariants(args), ["phases"]);
  const inputs = selectInputs(args);
  const worker = decoderWorker(new WebAssembly.Module(readFileSync("build/groups-lookahead.wasm")));
  for (const start of [0, 3]) {
    assert.equal(inputs[start + 1].body, inputs[start + 2].body);
    for (const input of inputs.slice(start, start + 3)) {
      const result = await worker.fetch(request(input, fragmented(input.body)));
      assert.equal(await result.text(), input.expected);
      const warm = await worker.fetch(request({ ...input, path: input.path + "-warm" }));
      assert.equal(await warm.text(), input.expected + " ".repeat(6));
    }
  }
  for (const input of inputs.slice(1, 3)) {
    const bad = Buffer.from([200, 0, 0, 128, 0, 0, 4, 0]);
    assert.equal((await worker.fetch(request(input, bad))).status, 400);
  }
});

test("histogram windows carry split extensions and recover after invalid uploads", async () => {
  const { runtimeWasm } = await import("../bench/groups/runtime.js");
  const module = new WebAssembly.Module(readFileSync("build/groups-histogram.wasm"));
  const worker = runtimeWasm(module, true, "histogram");
  const rows = [...Array(groupWindow / 4 - 1).fill(row), { ...row, duration_ms: 16384 }, row];
  const [input] = wireInputs(rows, 3, 1);
  input.path = "/histogram";
  const bad = Buffer.from(input.body);
  bad.writeUInt32LE(0, groupWindow);
  for (const body of [bad, bad.subarray(0, groupWindow), bad.subarray(0, groupWindow + 1)]) {
    assert.equal((await worker.fetch(request(input, fragmented(body)))).status, 400);
    assert.equal(await (await worker.fetch(request(input, fragmented(input.body)))).text(), input.expected.trimEnd());
  }
});
