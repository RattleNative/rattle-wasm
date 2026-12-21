// Separate warmed lookup time from conversion and HTTP. Every case has a fixed
// input so the raw Wasm measurements can reuse the identical bytes in memory.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { RegExpRouter } from "hono/router/reg-exp-router";
import { bindRouter } from "../../examples/router/router.js";
import { TrieRouter } from "hono/router/trie-router";
import { smallRouter } from "./hono.js";

const mir = new WebAssembly.Module(readFileSync("build/router.wasm"));
const rust = new WebAssembly.Module(readFileSync("build/lookup/control.wasm"));
const decoder = new TextDecoder("utf-8", { fatal: true });
const report = {
  cpu: cpus()[0].model,
  node: process.version,
  rust: readFileSync("build/lookup/version", "utf8").trim(),
  hono: JSON.parse(readFileSync("node_modules/hono/package.json")).version,
  cases: [],
};
const rounds = 7;
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

function readHit(view, offset) {
  const ptr = Number(view.getBigUint64(offset + 8, true));
  if (!ptr) return null;
  const id = Number(view.getBigUint64(offset, true));
  const len = Number(view.getBigUint64(offset + 16, true));
  return { id, capture: decoder.decode(new Uint8Array(view.buffer, ptr, len)) };
}

function batch(fn, count) {
  let sum = 0;
  const start = performance.now();
  for (let i = 0; i < count; i++) sum += fn();
  const elapsed = performance.now() - start;
  assert.ok(Number.isSafeInteger(sum));
  return elapsed * 1e6 / count;
}

function compare(entries, cases) {
  const hono = makeHono(entries, RegExpRouter);
  const trie = makeHono(entries, TrieRouter);
  const direct = new WebAssembly.Instance(mir).exports;
  const full = bindRouter(direct, entries);
  const indexed = bindRouter(new WebAssembly.Instance(mir).exports, entries, { indexed: true });
  const control = new WebAssembly.Instance(rust).exports;
  const input = control.setup(entries.length);
  const result = direct.__input_base?.value ?? 65536;
  const lookup = direct["akashi::router::lookup"];
  const mirView = new DataView(direct.memory.buffer);
  const rustView = new DataView(control.memory.buffer);
  for (const [path, expected] of cases) {
    const bytes = Buffer.from(path);
    new Uint8Array(control.memory.buffer, input, bytes.length).set(bytes);
    assert.deepEqual(hono(path), expected);
    assert.deepEqual(trie(path), expected);
    assert.deepEqual(full(path), expected);
    assert.deepEqual(indexed(path), expected);
    const raw = () => {
      lookup(result, result + 24, result + 40);
      return result;
    };
    assert.deepEqual(readHit(mirView, raw()), expected);
    for (const tree of [false, true]) {
      assert.deepEqual(readHit(rustView, control.lookup(bytes.length, tree)), expected);
    }
    const score = hit => hit ? hit.id + hit.capture.length : -1;
    const tests = {
      regexp: () => score(hono(path)),
      trie: () => score(trie(path)),
      mirFull: () => score(full(path)),
      mirIndexed: () => score(indexed(path)),
      mirRaw: raw,
      rustRaw: () => control.lookup(bytes.length, false),
      rustTree: () => control.lookup(bytes.length, true),
    };
    time(entries.length, path, tests);
  }
}

function time(size, path, tests) {
  const names = Object.keys(tests);
  const batches = {};
  const counts = {};
  for (const name of names) {
    batches[name] = [];
    batch(tests[name], 1000);
    const ns = batch(tests[name], 2000);
    counts[name] = Math.min(500000, Math.max(500, Math.ceil(5e6 / ns)));
  }
  for (let i = 0; i < rounds; i++) {
    for (const name of names) {
      const ns = batch(tests[name], counts[name]);
      batches[name].push(Number(ns.toFixed(2)));
    }
    names.push(names.shift());
  }
  const medians = Object.fromEntries(Object.entries(batches).map(([k, v]) => [k, median(v)]));
  console.log(size, path, medians);
  report.cases.push({ routes: size, path, counts, batches, median_ns: medians });
}

function makeHono(entries, Router) {
  if (entries.length === 4) return smallRouter(Router);
  const router = new Router();
  for (const [prefix, , id] of entries) router.add("GET", prefix + "/:id", id);
  return path => {
    const [hits] = router.match("GET", path);
    return hits.length ? { id: hits[0][0], capture: path.slice(7) } : null;
  };
}

const small = [
  ["/health", "exact", 0],
  ["/users", "param", 7],
  ["/assets", "wildcard", 8],
  ["/org", "segments", 9, ":user/items/:item"],
];
compare(small, [
  ["/health", { id: 0, capture: "" }],
  ["/users/42", { id: 7, capture: "42" }],
  ["/assets/css/app.css", { id: 8, capture: "css/app.css" }],
  ["/org/a/items/42", { id: 9, capture: "a/items/42" }],
  ["/missing", null],
]);

const entries = Array.from({ length: 256 }, (_, id) =>
  ["/r" + String(id).padStart(4, "0"), "param", id]);
compare(entries, [
  ["/r0000/42", { id: 0, capture: "42" }],
  ["/r0255/42", { id: 255, capture: "42" }],
  ["/r9999/42", null],
]);

function variants(routes) {
  return {
    regexp: () => makeHono(routes, RegExpRouter),
    trie: () => makeHono(routes, TrieRouter),
    mirFull: () => bindRouter(new WebAssembly.Instance(mir).exports, routes),
    mirIndexed: () => bindRouter(new WebAssembly.Instance(mir).exports, routes, { indexed: true }),
  };
}

// Vary the route and capture on every call. Each candidate sees the same cycle.
const cycle = entries.map((_, i) => {
  const id = (i * 73 + 19) % entries.length;
  return { path: entries[id][0] + "/" + i, expected: { id, capture: String(i) } };
});
const mixed = {};
for (const [name, create] of Object.entries(variants(entries))) {
  const match = create();
  for (const { path, expected } of cycle) assert.deepEqual(match(path), expected);
  let i = 0;
  mixed[name] = () => {
    const hit = match(cycle[i++ % cycle.length].path);
    return hit.id + hit.capture.length;
  };
}
time(entries.length, "rotating hits", mixed);

// Force lazy setup, then estimate retained JS heap across many live instances.
// Record Wasm capacity separately. V8 heap statistics omit linear memory.
function used() {
  global.gc();
  global.gc();
  return process.memoryUsage().heapUsed;
}

function retained(create, path) {
  const routers = [];
  const before = used();
  for (let i = 0; i < 32; i++) {
    const match = create();
    match(path);
    routers.push(match);
  }
  const delta = used() - before;
  assert.ok(routers.every(match => match(path)));
  return Math.round(delta / routers.length);
}

report.memory = [];
for (const routes of [small, entries]) {
  const path = routes.length === 4 ? "/health" : "/r0255/42";
  for (const [name, create] of Object.entries(variants(routes))) {
    const samples = Array.from({ length: 5 }, () => retained(create, path));
    const linearBytes = name.startsWith("mir") ? new WebAssembly.Instance(mir).exports.memory.buffer.byteLength : 0;
    const row = { routes: routes.length, name, samples, medianHeapBytes: median(samples), linearBytes };
    report.memory.push(row);
    console.log(row);
  }
}
writeFileSync("build/lookup.json", JSON.stringify(report, null, 2) + "\n");
