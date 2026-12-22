import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTestHarness } from "wrangler";
import { bindByteExports } from "../examples/bytes.js";
import { bindSharedReport, bodyLimit } from "../examples/events/binding.js";
import { transferReader } from "./transfer-reader.js";
import { aggregateStream } from "../examples/events/stream.js";
import { fusedWorker } from "../examples/fused/http.js";
import { selectInputs } from "../bench/staging/stats.js";

const module = new WebAssembly.Module(readFileSync("build/fused-hybrid.wasm"));
const fixtures = selectInputs(["--runtime"]);

test("one page retains the byte descriptor across full JSON windows and route changes", () => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const api = new WebAssembly.Instance(module).exports;
  assert.equal(api.__input_base.value, 32768);
  const bind = bindByteExports(api);
  const words = bind("akashi::words::count");
  const image = bind("akashi::rgba::summary");
  const report = bindSharedReport(api, "latency");
  assert.equal(report.capacity, bodyLimit);
  assert.equal(words.capacity, 32728);
  const block = Buffer.alloc(words.capacity, 255);
  const line = '{"cached":false,"status":200,"duration_ms":4294967295}';
  const row = Buffer.from(line.padEnd(bodyLimit));
  const expected = { records: 1, matched: 1, count: 1, sum: 4294967295, min: 4294967295, max: 4294967295 };
  const full = Buffer.concat([row, Buffer.from("\n")]);
  for (let i = 0; i < 3; i++) {
    assert.equal(words.run(block).result.getUint32(8, true), 1);
    assert.deepEqual(report.aggregate(row), expected);
    const { result } = image.run(block);
    assert.equal(result.getUint32(8, true), block.length / 4);
    assert.equal(result.getUint32(16, true), 255 * block.length / 4);
    assert.deepEqual(report.prefix(full), { ...expected, consumed: bodyLimit + 1 });
    assert.equal(words.run(block).result.getUint32(16, true), block.length);
    assert.equal(report.aggregate(Buffer.from(line)).sum, 4294967295);
    assert.equal(image.run(block).result.getUint32(0, true), block.length / 4);
    assert.deepEqual(report.aggregate(Buffer.alloc(0)), { records: 0, matched: 0, count: 0, sum: 0, min: null, max: null });
  }
  assert.throws(() => report.aggregate(full), RangeError);
  assert.equal(api.memory.buffer.byteLength, 65536);
});

test("one fused instance serves all routes with the same byte-for-byte contracts", async t => {
  const instance = t.mock.method(WebAssembly, "Instance");
  const app = fusedWorker(module);
  for (const input of fixtures) {
    const reply = await app.request(input.path, { method: "POST", body: input.body });
    assert.equal(reply.status, 200);
    assert.equal(await reply.text(), input.expected);
  }
  assert.equal(instance.mock.callCount(), 1);
});

test("concurrent fragmented requests stay independent after failed and successful uploads", async t => {
  const server = createTestHarness({ workers: [{ configPath: "./examples/fused/wrangler.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const cases = [...fixtures,
    { path: "/rgba", body: Buffer.alloc(32729), status: 400, expected: "Expected complete RGBA pixels." },
    { path: "/http/latency", body: " ".repeat(bodyLimit + 1), status: 413, expected: "" },
    { path: "/words", body: "abc", status: 200, expected: '{"lines":0,"words":1,"bytes":3}' },
  ];
  async function* chunks(input) {
    const data = Buffer.from(input);
    for (let i = 0; i < data.length; i += 8191) {
      yield data.subarray(i, i + 8191);
      await new Promise(resolve => setImmediate(resolve));
    }
  }
  for (let i = 0; i < 2; i++) {
    await Promise.all(cases.map(async input => {
      const reply = await fetch(new URL(input.path, url), { method: "POST", duplex: "half", body: chunks(input.body) });
      assert.equal(reply.status, input.status);
      assert.equal(await reply.text(), input.expected);
    }));
  }
});

test("batched reads share one page across routes and reject incomplete inputs", async () => {
  const app = fusedWorker(module, { windowsPerRead: 4 });
  const cases = [...fixtures,
    { path: "/rgba", body: Buffer.alloc(32728 * 3 + 3), status: 400, expected: "Expected complete RGBA pixels." },
    { path: "/http/latency", body: "{}\n".repeat(12000) + " ".repeat(bodyLimit + 1), status: 413, expected: "" },
  ];
  await Promise.all(cases.map(async ({ path, body, status, expected }) => {
    const bytes = Buffer.from(body);
    const stream = transferReader(bytes);
    const request = new Request("http://localhost" + path, {
      method: "POST", headers: { "Content-Length": String(bytes.length) },
    });
    Object.defineProperty(request, "body", { value: stream });
    const reply = await app.fetch(request);
    assert.equal(reply.status, status);
    assert.equal(await reply.text(), expected);
    assert.equal(stream.reads.length, bytes.length === 1048576 ? 9 : 1);
    assert.equal(stream.canceled, status === 413);
    assert.equal(stream.released, true);
  }));
});

test("batching changes transport reads while preserving the JSON binding calls and copy volume", async () => {
  const { body, expected } = fixtures.find(input => input.label === "stats-1MiB");
  const api = new WebAssembly.Instance(module).exports;
  const report = bindSharedReport(api, "latency");
  const bytes = Buffer.from(body);
  for (const [width, reads] of [[1, 33], [2, 17], [4, 9], [8, 5]]) {
    const stream = transferReader(bytes);
    const sizes = [];
    const kernel = {
      ...report,
      prefix(block) { sizes.push(block.length); return report.prefix(block); },
      aggregate(block) { sizes.push(block.length); return report.aggregate(block); },
    };
    const response = await aggregateStream(stream, kernel, bytes.length, true, width);
    assert.equal(await response.text(), expected);
    assert.equal(stream.reads.length, reads);
    assert.equal(stream.reads[0], width * (bodyLimit + 1));
    // Each full window includes nine bytes of the next 64-byte row.
    assert.deepEqual(sizes, [...Array(32).fill(bodyLimit + 1), 10240]);
    assert.equal(sizes.reduce((a, b) => a + b), bytes.length + 32 * 9);
  }
});

test("adaptive reads cap extra buffers across routes and release them after a slow upload", async () => {
  const widths = new WeakMap();
  const app = fusedWorker(module, {
    windowsPerRead: "adaptive", onReadWidth(body, width) { widths.set(body, width); },
  });
  function send(path, input, hint = input.length, pause = null) {
    const stream = transferReader(input);
    const req = new Request("http://localhost" + path, {
      method: "POST", headers: hint === null ? {} : { "Content-Length": String(hint) },
    });
    Object.defineProperty(req, "body", { value: stream });
    const read = stream.readAtLeast.bind(stream);
    stream.readAtLeast = async (n, target) => {
      if (pause) await pause;
      return read(n, target);
    };
    return { stream, reply: app.fetch(req) };
  }
  const words = Buffer.alloc(65536, 65);
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const a = send("/words", words, words.length, first.promise);
  const b = send("/rgba", words, words.length, second.promise);
  const row = Buffer.from(fixtures.find(f => f.label === "stats-1MiB").body);
  const c = send("/http/latency", row);
  assert.equal((await c.reply).status, 200);
  assert.deepEqual([a, b, c].map(r => widths.get(r.stream)), [2, 2, 1]);
  assert.equal(c.stream.reads[0], bodyLimit + 1);
  first.resolve();
  assert.equal((await a.reply).status, 200);
  assert.equal(a.stream.reads[0], 65456);
  for (const [hint, width] of [[null, 1], ["bad", 1], [1, 1], [64913, 1], [64914, 2]]) {
    const request = send("/http/latency", row, hint);
    assert.equal((await request.reply).status, 200);
    assert.equal(widths.get(request.stream), width);
  }
  const rejected = send("/http/latency", words);
  assert.equal((await rejected.reply).status, 413);
  assert.equal(rejected.stream.canceled, true);
  const again = send("/words", words);
  assert.equal((await again.reply).status, 200);
  assert.equal(widths.get(again.stream), 2);
  second.resolve();
  assert.equal((await b.reply).status, 200);
  assert.equal(b.stream.released, true);
});

test("RGBA benchmark stages separate copies, calls, and computation across read widths", async () => {
  const { pixelStage } = await import("../bench/pixel-stages.js");
  const { rgbaHandler } = await import("../examples/rgba/stream.js");
  const { body, expected } = fixtures.find(f => f.label === "rgba-1MiB");
  const symbol = "akashi::rgba::summary";
  for (const mode of ["read", "copy", "empty", "full"]) {
    for (const width of [1, 2, 4, 8]) {
      const api = new WebAssembly.Instance(module).exports;
      const sizes = [];
      const stage = pixelStage({ ...api, [symbol](base, descriptor) {
        sizes.push(Number(new DataView(api.memory.buffer).getBigUint64(descriptor + 8, true)));
        api[symbol](base, descriptor);
      } }, mode);
      const stream = transferReader(body);
      const app = rgbaHandler(stage, { windowsPerRead: width });
      const reply = await app.fetch({ method: "POST", headers: new Headers(), body: stream });
      assert.equal(reply.status, 200);
      assert.deepEqual(await reply.json(), mode === "full" ? JSON.parse(expected)
        : { pixels: 262144, opaque: 0, luma: 0 });
      assert.equal(stream.reads.length, Math.ceil(body.length / (width * stage.capacity)));
      assert.deepEqual(sizes, mode === "full" ? [...Array(32).fill(32728), 1280]
        : mode === "empty" ? Array(33).fill(0) : []);
      const stored = new Uint8Array(api.memory.buffer, api.__input_base.value + 40, 1280);
      assert.deepEqual(stored, mode === "read" ? new Uint8Array(1280) : new Uint8Array(body.subarray(-1280)));
    }
  }
  assert.throws(() => pixelStage(new WebAssembly.Instance(module).exports, "unknown"), /Unknown/);
});
