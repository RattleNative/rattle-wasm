import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gate } from "../bench/staging/gate.js";
import { inputs, measure } from "../bench/staging/client.js";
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
