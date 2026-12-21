import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createWorker } from "../examples/router/fetch.js";
import { bindRouter, createRouter } from "../examples/router/router.js";

const mod = new WebAssembly.Module(readFileSync("build/router.wasm"));
const routes = [
  ["/health", "exact", 0],
  ["/users", "param", 7],
  ["/users/me", "exact", 12],
  ["/assets", "wildcard", 8],
  ["/org", "segments", 9, ":user/items/:item"],
];

test("direct Akashi lookup reserves half a page for host data", () => {
  assert.deepEqual(WebAssembly.Module.imports(mod), []);
  assert.deepEqual(WebAssembly.Module.exports(mod), [
    { name: "memory", kind: "memory" },
    { name: "__input_base", kind: "global" },
    { name: "akashi::router::lookup", kind: "function" },
  ]);
  const api = new WebAssembly.Instance(mod).exports;
  assert.equal(api.memory.buffer.byteLength, 65536);
  assert.equal(api.__input_base.value, 32768);
});

test("route order, empty matches, and captured request bytes agree with native Rattle", () => {
  const match = createRouter(mod, routes);
  const paths = ["", "/", "/users/me", "/users/a%2Fb", "/assets", "/health", "/health/",
    "/org/abc/items/42", "/org/abc/items/", "/org//items/x", "/org/abc/item/42",
    "/org/abc/items/42/details", "/users/雪😀", "/assets/\uFEFFabc"];
  for (const prefix of ["/health", "/users", "/assets", "/org", "/other"]) {
    for (const part of ["", "a", "b/", "a/b", "雪", "//", "?", "items"]) {
      for (const suffix of ["", "/", "/items/1", "/items/x/y"]) {
        paths.push(prefix + "/" + part + suffix);
      }
    }
  }
  for (const length of [1, 15, 16, 17, 255, 256, 257, 1024, 8192]) {
    const part = "x".repeat(length);
    paths.push("/users/" + part, "/users/" + part + "/", "/org/" + part + "/items/y");
  }
  const expected = execFileSync("build/native/oracle", ["router", ...paths], { encoding: "utf8" });
  const actual = paths.map(path => {
    const hit = match(path);
    return hit ? `${hit.id} ${hit.capture}\n` : "-\n";
  }).join("");
  assert.equal(actual, expected);
  assert.deepEqual(match("/users/me"), { id: 7, capture: "me" });
  assert.deepEqual(match("/assets"), { id: 8, capture: "" });
  assert.deepEqual(match("/health"), { id: 0, capture: "" });
  assert.equal(match("/health/"), null);
});

test("the adapter checks its inputs and snapshots each borrowed capture", () => {
  assert.equal(createRouter(mod, [])("/health"), null);
  const match = createRouter(mod, routes);
  assert.throws(() => match(42), TypeError);
  const first = match("/assets/a/b");
  assert.throws(() => match("/assets/" + "x".repeat(65536)), RangeError);
  assert.equal(match("/assets/next").capture, "next");
  assert.equal(first.capture, "a/b");
  assert.throws(() => createRouter(mod, [["/", "other", 0]]), TypeError);
  assert.throws(() => createRouter(mod, [["/", "exact", -1]]), TypeError);
  assert.throws(() => createRouter(mod, [["/", "segments", 3]]), TypeError);
  assert.throws(() => createRouter(mod, Array(2000).fill(routes[0])), RangeError);
  for (const length of [255, 256, 257, 1024]) {
    const prefix = "x".repeat(length);
    const route = createRouter(mod, [[prefix, "exact", Number.MAX_SAFE_INTEGER]]);
    assert.equal(route(prefix).id, Number.MAX_SAFE_INTEGER);
    assert.equal(route(prefix.slice(1) + "y"), null);
  }
});

test("workerd uses a single direct MIR module for GET routing", async t => {
  const { createTestHarness } = await import("wrangler");
  const server = createTestHarness({ workers: [{ configPath: "./wrangler.router.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const get = path => fetch(new URL(path, url));
  for (const [path, id, capture] of [
    ["/health", 0, ""],
    ["/users/a%2Fb?ignore=1", 7, "a%2Fb"],
    ["/assets/css/app.css", 8, "css/app.css"],
    ["/org/a/items/b", 9, "a/items/b"],
  ]) {
    const res = await get(path);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { id, capture });
  }
  assert.equal((await get("/users/")).status, 404);
  assert.equal((await get("/" + "a".repeat(8192))).status, 414);
  const post = await fetch(new URL("/health", url), { method: "POST" });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("Allow"), "GET");
});

test("the Fetch adapter enforces the method and path limit before matching", async () => {
  const worker = createWorker(path => {
    assert.ok(path.length <= 8192);
    return path.length === 8192 ? { id: 1, capture: "" } : null;
  });
  const path = "https://example.com/" + "a".repeat(8191);
  assert.equal(worker.fetch(new Request(path + "a")).status, 414);
  assert.equal(worker.fetch(new Request(path, { method: "POST" })).status, 405);
  assert.equal(worker.fetch(new Request("https://example.com/")).status, 404);
  assert.deepEqual(await worker.fetch(new Request(path + "?q=1")).json(), { id: 1, capture: "" });
});

test("an optional first-segment index preserves order and fallback semantics", () => {
  const groups = [
    ["/users", "param", 1],
    ["/assets", "wildcard", 2],
    ["/users/me", "exact", 3],
    ["/org", "segments", 4, ":id/items/:item"],
    ["/users", "wildcard", 5],
    ["/", "wildcard", 6],
    ["/assets/fixed", "exact", 7],
  ];
  const paths = ["", "/", "//a", "users", "/users", "/users/me", "/users/雪", "/users/a/b",
    "/assets/fixed", "/assets", "/assets/", "/org/3/items/1", "/users2", "/unknown", "/雪"];
  for (const entries of [
    groups, [...groups].reverse(), [["", "wildcard", 8], ...groups],
    [...groups, ["/雪", "exact", 9]], [groups[0]], [],
  ]) {
    const linear = createRouter(mod, entries);
    const indexed = createRouter(mod, entries, { indexed: true });
    for (const path of paths) assert.deepEqual(indexed(path), linear(path), path);
    assert.throws(() => indexed("x".repeat(65536)), RangeError);
  }
});

test("both memory profiles accept a path ending at the last byte of memory", t => {
  const root = process.env.AKASHI ?? "../hono";
  const dir = mkdtempSync(join(tmpdir(), "rattle-profile-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "large.wasm");
  execFileSync("tools/rt2wasm.sh", ["--memory", root + "/src/lib.rt", "akashi", file, "router::lookup"]);
  const large = new WebAssembly.Module(readFileSync(file));
  for (const [module, bytes] of [[mod, 32768], [large, 65536]]) {
    const lookup = createRouter(module, [["/a", "wildcard", 5]]);
    // Slice headers and result, a route, the prefix, and the path's first three bytes.
    const suffix = "z".repeat(bytes - 56 - 48 - 2 - 3);
    assert.deepEqual(lookup("/a/" + suffix), { id: 5, capture: suffix });
    assert.throws(() => lookup("/a/" + suffix + "x"), RangeError);
    assert.equal(lookup("/a/ok").capture, "ok");
  }
});

test("short ASCII and UTF-8 paths share the same capture and capacity rules", () => {
  const match = createRouter(mod, [["/a", "wildcard", Number.MAX_SAFE_INTEGER]]);
  for (const n of [0, 1, 60, 61, 62, 63, 64, 65, 128]) {
    for (const tail of ["", "雪", "😀", "\u007f", "\u0080", "\ud800"]) {
      const text = "a".repeat(n) + tail;
      const expected = new TextDecoder().decode(new TextEncoder().encode(text));
      assert.deepEqual(match("/a/" + text), { id: Number.MAX_SAFE_INTEGER, capture: expected });
    }
  }
  assert.throws(() => match("/a/" + "雪".repeat(12000)), RangeError);
  assert.equal(match("/a/recovered").capture, "recovered");
});

test("indexed ranges retain wide groups and handle expanded host memory", () => {
  const entries = Array.from({ length: 512 }, (_, i) => ["/a/" + i, "exact", i]);
  entries.splice(1, 0, ["/b", "param", 512]);
  const match = createRouter(mod, entries, { indexed: true });
  assert.deepEqual(match("/a/511"), { id: 511, capture: "" });
  assert.deepEqual(match("/b/ok"), { id: 512, capture: "ok" });
  assert.equal(match("/a/512"), null);

  // A caller can grow memory before binding. Keep oversized groups linear.
  const api = new WebAssembly.Instance(mod).exports;
  api.memory.grow(2);
  const large = Array.from({ length: 2048 }, (_, i) => ["/a/" + i, "exact", i]);
  large.push(["/b", "param", 2048]);
  const expanded = bindRouter(api, large, { indexed: true });
  assert.deepEqual(expanded("/a/2047"), { id: 2047, capture: "" });
  assert.deepEqual(expanded("/b/ok"), { id: 2048, capture: "ok" });
});
