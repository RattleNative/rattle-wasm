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
