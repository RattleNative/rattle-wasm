import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bindResponse } from "../examples/response/response.js";
import { createRouter } from "../examples/router/router.js";
import { createWorker } from "../examples/router/fetch.js";
import { routes } from "../examples/router/routes.js";
import { routes as many } from "../bench/lookup/large.js";

const module = new WebAssembly.Module(readFileSync("build/response.wasm"));
const router = new WebAssembly.Module(readFileSync("build/router.wasm"));
const instance = () => new WebAssembly.Instance(module).exports;

test("the Rattle response module uses one page and no host imports", () => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.deepEqual(WebAssembly.Module.exports(module).map(e => e.name),
    ["memory", "__input_base", "akashi::reply::respond"]);
  assert.equal(instance().memory.buffer.byteLength, 65536);
});

test("native Rattle, Wasm, and the JS adapter produce identical JSON bytes", async () => {
  const paths = ["/health", "/health/", "/users", "/users/me", "/users/a%2Fb",
    "/users/雪😀", "/assets", "/assets/\uFEFF", "/assets/a/b", "/org/a/items/42", "/missing"];
  for (let i = 1; i < 128; i++) paths.push("/assets/pre" + String.fromCharCode(i) + "post");
  const native = execFileSync("build/native/oracle", ["response", ...paths], { encoding: "utf8" }).split("\n");
  const send = bindResponse(instance(), routes);
  const match = createRouter(router, routes);
  for (const [i, path] of paths.entries()) {
    const hit = match(path);
    const response = send(path);
    const text = await response.text();
    assert.equal(response.status, hit ? 200 : 404);
    assert.equal(response.headers.get("content-type"), hit ? "application/json" : null);
    assert.equal(text, hit ? JSON.stringify(hit) : "");
    assert.equal(native[i], response.status + " " + Number(!!hit) + " " + text);
  }
  assert.equal(native.length, paths.length + 1);
});

test("decimal IDs, JSON escapes, and snapshots survive input reuse", async () => {
  for (const id of [0, 9, 10, 99, 100, 2 ** 32, Number.MAX_SAFE_INTEGER]) {
    const api = instance();
    const send = bindResponse(api, [["/x", "wildcard", id]]);
    const capture = String.fromCharCode(...Array.from({ length: 128 }, (_, i) => i)) + "雪😀";
    const first = send("/x/" + capture);
    const next = send("/x/next");
    new Uint8Array(api.memory.buffer).fill(0);
    assert.equal(await first.text(), JSON.stringify({ id, capture }));
    assert.equal(await next.text(), JSON.stringify({ id, capture: "next" }));
  }
});

test("short outputs never expose partial or stale bytes and recover on the next request", async () => {
  const send = bindResponse(instance(), routes);
  for (const suffix of ["x".repeat(8211), "\0".repeat(1368) + "xxx"]) {
    const exact = send("/assets/" + suffix);
    assert.equal((await exact.arrayBuffer()).byteLength, 8232);
    const failed = send("/assets/" + suffix + "x");
    assert.equal(failed.status, 507);
    assert.equal(failed.body, null);
  }
  assert.equal(send("/assets/" + "\0".repeat(1370)).status, 507);
  assert.equal(await send("/health").text(), '{"id":0,"capture":""}');
  assert.throws(() => bindResponse(instance(), Array(330).fill(routes[0])), /less than 8 KiB/);
});

test("indexed responses support 256 groups, misses, and a maximum path", async () => {
  const send = bindResponse(instance(), many(), { indexed: true });
  for (let i = 0; i < 256; i++) {
    const path = "/r" + String(i).padStart(4, "0") + "/" + i;
    assert.deepEqual(await send(path).json(), { id: i, capture: String(i) });
  }
  assert.equal(send("/unknown/42").status, 404);
  const capture = "x".repeat(8192 - 7);
  assert.deepEqual(await send("/r0255/" + capture).json(), { id: 255, capture });
});

test("the adapter checks media and length before exposing guest output", async () => {
  const api = instance();
  const fake = (status, media, length) => bindResponse({
    ...api,
    "akashi::reply::respond"(ptr) {
      const view = new DataView(api.memory.buffer);
      for (const [i, n] of [status, media, length].entries()) view.setBigUint64(ptr + i * 8, BigInt(n), true);
    },
  }, routes);
  assert.throws(() => fake(200, 1, 2 ** 32 + 1)("/health"), RangeError);
  assert.throws(() => fake(200, 2, 1)("/health"), RangeError);
  assert.throws(() => fake(404, 0, 1)("/health"), RangeError);
  assert.equal(fake(201, 1, 0)("/health").status, 201);
});

test("workerd returns the same bytes and headers as the JS Worker under concurrency", async t => {
  const { createTestHarness } = await import("wrangler");
  const server = createTestHarness({ workers: [{ configPath: "./wrangler.response.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const reference = createWorker(createRouter(router, routes));
  const paths = ["/health", "/org/a/items/b", "/users/a%2Fb?ignore=1", "/assets/雪",
    "/missing", "/assets/" + "z".repeat(8184), "/assets/" + "x".repeat(8185)];
  for (let i = 0; i < 32; i++) paths.push("/users/" + i + "a".repeat(i * 40));
  const responses = await Promise.all(paths.map(path => fetch(new URL(path, url))));
  for (const [i, response] of responses.entries()) {
    const expected = reference.fetch(new Request(new URL(paths[i], url)));
    assert.equal(response.status, expected.status);
    assert.equal(response.headers.get("Content-Type"), expected.headers.get("Content-Type"));
    assert.deepEqual(await response.arrayBuffer(), await expected.arrayBuffer());
  }
  const post = await fetch(new URL("/health", url), { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("Allow"), "GET");
});

test("the eight-byte scan handles each escape position and unaligned UTF-8", async () => {
  const send = bindResponse(instance(), routes);
  for (let i = 0; i < 24; i++) {
    for (const special of ['"', "\\", "\0", "\t", "\n", "\x1f", " ", "雪", "😀"]) {
      const capture = "a".repeat(i) + special + "b".repeat(24 - i);
      assert.equal(await send("/assets/" + capture).text(), JSON.stringify({ id: 8, capture }));
    }
  }
});
