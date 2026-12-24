import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTestHarness } from "wrangler";
import { groupInputs } from "../bench/groups/fixtures.js";
import hono, { report } from "../bench/groups/hono.js";
import { sizes } from "../bench/groups/limits.js";
import { selectInputs } from "../bench/staging/stats.js";
import { selectedVariants } from "../bench/staging/variants.js";
import { groupRoutes, groupedWorker, groupWindow } from "../examples/groups/http.js";
import { transferReader } from "./transfer-reader.js";

const load = name => new WebAssembly.Module(readFileSync("build/" + name + ".wasm"));
const latency = groupedWorker(load("grouped-latency"), ["latency"]);
const modules = ["groups-combined", "groups-separate"].map(load);
const apps = modules.map(module => groupedWorker(module, sizes.map(n => "g" + n)));

async function post(app, path, body, status = 200) {
  const response = await app.request(path, { method: "POST", body });
  assert.equal(response.status, status);
  return response.text();
}

test("compiled ranges preserve order, empty groups, endpoints, and wide sums", async () => {
  const row = duration_ms => JSON.stringify({ cached: false, status: 200, duration_ms });
  const lines = [row(0), row(9), row(10), row(99), row(1000), row(4294967295), row(4294967295),
    row(4294967296), row(10.25), row(11) + "!", "", "null", row(100).replace("false", "true"),
    row(10).replace("cached", "c\\u0061ched"), '{"status":200,"cached":false}'];
  const actual = JSON.parse(await post(latency, "/latency", lines.join("\r\n")));
  assert.deepEqual(actual, { records: lines.length, groups: [
    { lo: 0, hi: 9, count: 2, sum: 9, min: 0, max: 9 },
    { lo: 10, hi: 99, count: 3, sum: 119, min: 10, max: 99 },
    { lo: 100, hi: 999, count: 0, sum: 0, min: null, max: null },
    { lo: 1000, hi: 4294967295, count: 3, sum: 8589935590, min: 1000, max: 4294967295 },
  ] });
  const empty = JSON.parse(await post(latency, "/latency", null));
  assert.equal(empty.records, 0);
  assert.ok(empty.groups.every(g => g.count === 0 && g.min === null && g.max === null));
});

test("both Wasm strategies copy each input byte once, including the final partial window", async t => {
  const set = Uint8Array.prototype.set;
  let written = 0;
  t.mock.method(Uint8Array.prototype, "set", function (bytes, offset) {
    if (this.buffer.byteLength === 65536 && this.byteOffset === 32768 + 576) written += bytes.length;
    return set.call(this, bytes, offset);
  });
  for (const [i, module] of modules.entries()) {
    const api = new WebAssembly.Instance(module).exports;
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    assert.equal(api.memory.buffer.byteLength, 65536);
    for (const fixture of groupInputs()) {
      const { path, body, expected } = fixture;
      const key = "akashi::" + path.slice(1) + "::";
      assert.equal(Object.hasOwn(api, key + "single"), i === 1);
      assert.equal(Object.hasOwn(api, key + "aggregate"), i === 0);
      written = 0;
      assert.equal(await post(apps[i], path, body), expected);
      assert.equal(written, body.length);
    }
  }
});

test("overlapping reports remain independent across concurrent BYOB transfers", async () => {
  for (const app of [...apps, hono]) {
    await Promise.all([...groupInputs(16), ...groupInputs(1024)].map(async ({ path, body, expected }) => {
      const req = new Request("https://example.org" + path, { method: "POST" });
      const stream = transferReader(Buffer.from(body));
      Object.defineProperty(req, "body", { value: stream });
      assert.equal(await (await app.fetch(req)).text(), expected);
      assert.equal(stream.released, true);
    }));
  }
});

test("line limits include CR and handle EOF at the exact boundary", async () => {
  const longest = " ".repeat(groupWindow - 1);
  for (const suffix of ["", "\n"]) {
    assert.equal(JSON.parse(await post(latency, "/latency", longest + suffix)).records, 1);
  }
  assert.equal(await post(latency, "/latency", "{}\n" + longest + "\r\n", 413), "");
  assert.equal(await post(latency, "/latency", longest + " ", 413), "");
});

test("sums above the safe integer limit are serialized as exact decimal digits", async () => {
  const app = groupRoutes([["wide", {
    ranges: [[0, 1]],
    reduce(_, totals) {
      totals[0].sum = 9007199254740993n;
      return 1;
    },
  }]]);
  assert.match(await post(app, "/wide", "{}"), /"sum":9007199254740993,/);
});

test("reversed and oversized range declarations fail at compile time", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-groups-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "invalid.rt");
  for (const ranges of ["5..=4", Array(17).fill("1..=1").join(",")]) {
    writeFileSync(file, '#![dialect(Rattle)]\ncrate::event_schema!(b"ok" == true, stats b"ms" by [' + ranges + ']);\n');
    const result = spawnSync("bash", ["tools/json.sh", "--groups-hybrid", join(dir, "invalid.wasm"), file],
      { encoding: "utf8" });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /check_ranges/);
  }
});

test("workerd rejects a late oversized row and can reuse the instance", async t => {
  const server = createTestHarness({ workers: [{ configPath: "./examples/groups/wrangler.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const send = body => fetch(new URL("/latency", url), { method: "POST", body });
  const first = '{"cached":false,"status":200,"duration_ms":99}\n';
  assert.equal((await send(first.repeat(3000) + " ".repeat(groupWindow))).status, 413);
  assert.equal((await (await send(first)).json()).groups[1].sum, 99);
});

test("staging distinguishes group counts without pooling unrelated sizes", () => {
  const flag = "--groups";
  const variants = selectedVariants([flag]);
  assert.deepEqual(variants, ["hono", "separate", "combined"]);
  const fixtures = selectInputs([flag]);
  assert.equal(new Set(fixtures.map(f => f.expected.length)).size, 4);
  const samples = variants.flatMap((variant, i) => fixtures.map(({ label }, index) => ({
    variant, label, index, cpu: i, wall: 5, ms: 10, phase: "timed", ok: true, outcome: "ok",
  })));
  const output = execFileSync(process.execPath, ["bench/staging/report.js", flag, "-"], {
    input: JSON.stringify({ clients: 1, rounds: 1, samples }), encoding: "utf8",
  });
  assert.match(output, /16-groups-256KiB combined/);
  assert.doesNotMatch(output, /NaN|1 MiB/);
});

test("automatic bins preserve arbitrary range semantics and the full u32 domain", t => {
  const dir = mkdtempSync(join(tmpdir(), "group-plans-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const regular = (n, step) => Array.from({ length: n }, (_, i) => [0, (i + 1) * step - 1]);
  const eight = regular(8, 11);
  const plans = [
    ["small", regular(7, 11), 0, ""],
    ["eight", eight, 11, ""],
    ["odd", regular(9, 1), 1, ", ordered"],
    ["wide", regular(8, 2 ** 29), 2 ** 29, ", ordered"],
    ["control", eight, 0, ", ordered, @direct"],
    ["uneven", eight.with(7, [0, 88]), 0, ", ordered"],
    ["shifted", eight.with(4, [1, 54]), 0, ""],
    ["duplicate", eight.with(4, eight[3]), 0, ""],
    ["reversed", eight.toReversed(), 0, ", ordered"],
    ["overlap", [[1, 6], [3, 10], [0, 0], [12, 90], [1, 6], [4, 7], [20, 20], [0, 4294967295]], 0, ""],
  ];
  const files = [];
  function source(name, text) {
    const path = join(dir, name + ".rt");
    writeFileSync(path, "#![dialect(Rattle)]\n" + text);
    files.push(path);
  }
  for (const [name, bounds, , hint] of plans) {
    const rules = bounds.map(([lo, hi]) => lo + "..=" + hi).join(", ");
    source(name, `crate::event_schema!(b"ok" == true, stats b"n" by [${rules}]${hint});
pub fn selected() -> u64 { BIN_WIDTH }
`);
  }
  // Expose compile-time decisions only in this test module. Correct totals
  // alone would also pass if the optimizer never selected cumulative bins.
  source("probe", `pub fn ranges() -> [u64; ${plans.length}] {
    [${plans.map(([name]) => "crate::" + name + "::selected()").join(", ")}]
}
pub fn aggregate(_: &[u8]) -> u64 { 0 }
`);
  const wasm = join(dir, "plans.wasm");
  execFileSync("bash", ["tools/json.sh", "--groups-hybrid", wasm, ...files]);
  const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(wasm))).exports;
  const base = api.__input_base.value;
  const words = new BigUint64Array(api.memory.buffer, base);
  api["akashi::probe::ranges"](base);
  assert.deepEqual([...words.slice(0, plans.length)], plans.map(([, , width]) => BigInt(width)));
  const input = new Uint8Array(api.memory.buffer, base + 576, groupWindow);
  const slice = new Uint32Array(api.memory.buffer, base + 544, 4);
  slice[0] = input.byteOffset;
  const edge = [0, 1, 6, 9, 10, 11, 12, 20, 54, 87, 88, 2 ** 29 - 1, 2 ** 29, 4294967295];
  for (const values of [[], [0], [87], [4294967295], [54, 12, 12, 88], ...edge.map(n => [n]), edge, edge.toReversed()]) {
    const lines = values.map(n => JSON.stringify({ ok: true, n }));
    lines.push("", '{"ok":true,"n":4294967296}', '{"ok":false,"n":0}', '{"ok":true,"n":1}x');
    const bytes = Buffer.from(lines.join("\r\n"));
    input.set(bytes);
    slice[2] = bytes.length;
    for (const [name, bounds] of plans) {
      const prefix = "akashi::" + name + "::";
      api[prefix + "ranges"](base);
      assert.deepEqual([...words.slice(0, 1 + 2 * bounds.length)], [bounds.length, ...bounds.flat()].map(BigInt));
      api[prefix + "aggregate"](base, base + 544);
      const expected = [lines.length, ...bounds.flatMap(([lo, hi]) => {
        const hits = values.filter(n => lo <= n && n <= hi);
        return hits.length ? [hits.length, hits.reduce((a, b) => a + b), Math.min(...hits), Math.max(...hits)]
          : [0, 0, 0, 0];
      })];
      assert.deepEqual([...words.slice(0, expected.length)], expected.map(BigInt), name);
    }
  }
  assert.equal(api.memory.buffer.byteLength, 65536);
});

test("the JS bin control requires whole, evenly spaced thresholds", () => {
  // A 160 ms span cannot be divided into three or nine equal integer bins.
  for (const n of [3, 9]) assert.throws(() => report(n, true), /evenly spaced/);
});

test("the prefix probe shares uploads and results across direct, automatic, and JS routes", async () => {
  const { prefixWorker } = await import("../bench/groups/prefix-probe.js");
  const app = prefixWorker(load("groups-prefix"));
  const args = ["--group-prefix"];
  assert.deepEqual(selectedVariants(args), ["phases"]);
  const fixtures = selectInputs(args);
  assert.equal(new Set(fixtures.map(f => f.body)).size, 1);
  assert.equal(new Set(fixtures.map(f => f.expected.length)).size, 6);
  assert.equal(new Set(fixtures.map(f => f.expected.trim())).size, 2);
  await Promise.all(fixtures.map(async ({ path, body, expected }) => {
    const req = new Request("https://example.org" + path, {
      method: "POST", headers: { "Content-Length": String(body.length) },
    });
    const stream = transferReader(Buffer.from(body));
    Object.defineProperty(req, "body", { value: stream });
    const response = await app.fetch(req);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), expected);
    assert.equal(stream.released, true);
  }));
  // Include gaps, duplicate values, and ignored rows in the JS baseline.
  const rows = [159, 0, 159, 80, 160].map(duration_ms =>
    JSON.stringify({ cached: false, status: 201, duration_ms }));
  const body = rows.concat(["null", "bad"]).join("\n");
  for (const group of [fixtures.slice(0, 3), fixtures.slice(3)]) {
    const answers = await Promise.all(group.map(async ({ path }) => {
      const req = new Request("https://example.org" + path, { method: "POST", body });
      const res = await app.fetch(req);
      assert.equal(res.status, 200);
      return res.json();
    }));
    assert.deepEqual(answers[1], answers[0]);
    assert.deepEqual(answers[2], answers[0]);
    assert.equal(answers[0].groups.at(-1).sum, 398);
  }
});
