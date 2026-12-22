import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTestHarness } from "wrangler";
import { copyWorker } from "../bench/byob/copies.js";
import { replay } from "../bench/byob/resident.js";
import { runtimeInputs } from "../bench/staging/stats.js";
import { checkTargets } from "../bench/byob/check.js";

test("workerd transfers ordinary BYOB targets and rejects Wasm-backed views", async t => {
  const server = createTestHarness({ workers: [{ configPath: "./bench/byob/wrangler.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  assert.equal((await fetch(url)).status, 400);
  const results = await checkTargets(url);
  assert.equal(results.reduce((n, r) => n + r.checked, 0), 32);
});

const module = new WebAssembly.Module(readFileSync("build/fused-hybrid.wasm"));
const fixtures = runtimeInputs([64]);

test("resident replay checks every block and rejects a changed input", () => {
  for (const fixture of fixtures) {
    const jobs = replay(module, fixture);
    assert.equal(jobs.blocks, 64);
    for (const job of [jobs.resident, jobs.copy, jobs.complete]) {
      assert.equal(job.run(), job.expected);
      jobs.verify();
    }
    const body = Buffer.from(fixture.body);
    body[body.length - 1] ^= 1;
    assert.throws(() => replay(module, { ...fixture, body }), assert.AssertionError);
  }
});

test("extra copies scale the exact bytes written without changing a result", async t => {
  const set = Uint8Array.prototype.set;
  let written = 0;
  t.mock.method(Uint8Array.prototype, "set", function (bytes, offset) {
    if (this.buffer.byteLength === 65536 && [32808, 33079, 33080].includes(this.byteOffset)) {
      written += bytes.length;
    }
    return set.call(this, bytes, offset);
  });
  for (const extra of [0, 4, 16]) {
    const app = copyWorker(module, extra);
    for (const { path, body, expected } of fixtures) {
      written = 0;
      const response = await app.request(path, { method: "POST", body });
      assert.equal(response.status, 200);
      assert.equal(await response.text(), expected);
      // Each of the 32 JSON prefixes also copies nine bytes of the next row.
      const bytes = body.length + (path === "/http/latency" ? 32 * 9 : 0);
      assert.equal(written, (1 + extra) * bytes);
    }
  }
});
