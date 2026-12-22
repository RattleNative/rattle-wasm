import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTestHarness } from "wrangler";
import { distributions } from "../bench/distribution/fixtures.js";
import hono from "../bench/distribution/hono.js";
import { distributionWorker } from "../examples/distribution/http.js";
import { transferReader } from "./transfer-reader.js";

const modules = ["distribution", "separate"].map(name =>
  new WebAssembly.Module(readFileSync("build/fused-" + name + "-hybrid.wasm")));
const apps = [...modules.map(distributionWorker), hono];
const fixtures = distributions();

async function check(app, path, body, expected, status = 200) {
  const response = await app.request(path, { method: "POST", body });
  assert.equal(response.status, status);
  assert.equal(await response.text(), expected);
}

test("one-pass and two-pass kernels share a page and copy each complete window once", async t => {
  const set = Uint8Array.prototype.set;
  let written = 0;
  t.mock.method(Uint8Array.prototype, "set", function (bytes, offset) {
    if (this.buffer.byteLength === 65536 && this.byteOffset === 32896) written += bytes.length;
    return set.call(this, bytes, offset);
  });
  assert.equal(new Set(fixtures.map(f => f.expected.length)).size, 4);
  for (const [i, module] of modules.entries()) {
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    const api = new WebAssembly.Instance(module).exports;
    assert.equal(api.memory.buffer.byteLength, 65536);
    assert.equal(Object.hasOwn(api, "akashi::latency::aggregate"), i === 1);
    assert.equal(Object.hasOwn(api, "akashi::rgba::summary"), i === 1);
    for (const { path, body, expected } of fixtures) {
      written = 0;
      await check(apps[i], path, body, expected);
      assert.equal(written, body.length);
    }
  }
});

test("latency bins include exact cutoffs, escaped fields, invalid rows, and wide sums", async () => {
  const values = [0, 9, 10, 99, 100, 999, 1000, 4294967295, 4294967295];
  const lines = values.map(n => JSON.stringify({ cached: false, status: 299, duration_ms: n }));
  lines[0] = lines[0].replace("cached", "c\\u0061ched");
  lines.push("", "{", '{"cached":false,"status":200,"duration_ms":4294967296}',
    '{"nested":[{"ignored":1}], "duration_ms":12,"status":200,"cached":false}');
  const expected = JSON.stringify({ records: 13, matched: 10, sum: values.reduce((a, b) => a + b, 12),
    min: 0, max: 4294967295, bins: [2, 3, 2, 3] });
  for (const app of apps) {
    await check(app, "/latency", lines.join("\r\n"), expected);
    await check(app, "/latency", " ".repeat(32456) + "\n{}",
      '{"records":2,"matched":0,"sum":0,"min":null,"max":null,"bins":[0,0,0,0]}');
    await check(app, "/latency", "{}\n" + " ".repeat(32457), "", 413);
    await check(app, "/latency", null, '{"records":0,"matched":0,"sum":0,"min":null,"max":null,"bins":[0,0,0,0]}');
  }
});

test("RGBA vector and scalar tails match a byte oracle at every bin boundary", async () => {
  const block = [0, 63, 64, 127, 128, 191, 192, 255].flatMap(y => [y, y, y, y]);
  const bytes = Buffer.alloc(65536, Buffer.from(block));
  for (let i = 4096; i < bytes.length; i++) bytes[i] = (i * 71 + (i >>> 7)) & 255;
  for (const pixels of [0, 1, 3, 4, 5, 7, 8, 8159, 8160, 8161, 16384]) {
    const input = bytes.subarray(0, pixels * 4);
    const bins = [0, 0, 0, 0];
    let luma = 0;
    let opaque = 0;
    for (let i = 0; i < input.length; i += 4) {
      const y = (77 * input[i] + 150 * input[i + 1] + 29 * input[i + 2] + 128) >>> 8;
      luma += y;
      bins[y >>> 6]++;
      if (input[i + 3] === 255) opaque++;
    }
    for (const app of apps) await check(app, "/rgba", input, JSON.stringify({ pixels, opaque, luma, bins }));
  }
  for (const app of apps) await check(app, "/rgba", bytes.subarray(1), "", 400);
});

test("interleaved transferred reads never retain the shared scratch across requests", async () => {
  for (const app of apps) {
    await Promise.all(fixtures.map(async ({ path, body, expected }) => {
      const request = new Request("https://example.org" + path, { method: "POST" });
      const reader = transferReader(Buffer.from(body));
      Object.defineProperty(request, "body", { value: reader });
      assert.equal(await (await app.fetch(request)).text(), expected);
      assert.equal(reader.released, true);
    }));
  }
});

test("workerd serves both one-pass reports on concurrent HTTP streams", async t => {
  const server = createTestHarness({ workers: [{ configPath: "./examples/distribution/wrangler.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  await Promise.all(fixtures.map(async ({ path, body, expected }) => {
    const response = await fetch(new URL(path, url), { method: "POST", body });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), expected);
  }));
});

test("distribution staging selects three controls and preserves all size groups", async () => {
  const { variants, selectedVariants } = await import("../bench/staging/variants.js");
  const { selectInputs } = await import("../bench/staging/stats.js");
  const { execFileSync } = await import("node:child_process");
  const flag = "--distribution";
  const names = selectedVariants([flag]);
  assert.deepEqual(names, ["hono", "separate", "combined"]);
  assert.deepEqual(variants({ combined: "", hono: "", separate: "" }), names);
  assert.throws(() => variants({ combined: "", hono: "" }), /complete/);
  assert.deepEqual(selectInputs([flag]), fixtures);
  const samples = names.flatMap((variant, i) => fixtures.map(({ label }, index) => ({
    variant, label, index, cpu: 3 - i, wall: 5, ms: 10, phase: "timed", ok: true, outcome: "ok",
  })));
  const output = execFileSync(process.execPath, ["bench/staging/report.js", flag, "-"], {
    input: JSON.stringify({ clients: 1, rounds: 1, samples }), encoding: "utf8",
  });
  assert.match(output, /latency-1MiB 1 MiB mean CPU ms 3.000 2.000 1.000/);
  assert.match(output, /rgba-1MiB 1 MiB mean CPU ms 3.000 2.000 1.000/);
});
