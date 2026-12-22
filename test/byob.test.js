import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestHarness } from "wrangler";
import { checkTargets } from "../bench/byob/check.js";

test("workerd transfers ordinary BYOB targets and rejects Wasm-backed views", async t => {
  const server = createTestHarness({ workers: [{ configPath: "./bench/byob/wrangler.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  assert.equal((await fetch(url)).status, 400);
  const results = await checkTargets(url);
  assert.equal(results.reduce((n, r) => n + r.checked, 0), 32);
});
