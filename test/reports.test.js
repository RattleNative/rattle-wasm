import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { bindEvents, bodyLimit } from "../examples/events/binding.js";
import { createWorker } from "../examples/events/fetch.js";

const dir = mkdtempSync(join(tmpdir(), "event-schemas-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function declare(name, expression) {
  const path = join(dir, name + ".rt");
  writeFileSync(path, `#![dialect(Rattle)]\ncrate::event_schema!(${expression});\n`);
  return path;
}

function compile(mode, ...paths) {
  const file = join(dir, mode + ".wasm");
  execFileSync("bash", ["tools/json.sh", "--schemas" + mode, file, ...paths], { stdio: "pipe" });
  return new WebAssembly.Module(readFileSync(file));
}

test("the compiler rejects ambiguous keys, bad ranges, and module collisions", () => {
  for (const expression of [
    'b"" == true, sum b"x"', 'b"x" == false, sum b"x"', 'b"ok" == true, sum b"x\\n"',
    'b"ok" == true, sum b"\\\\x"', 'b"s" in 501..=500, sum b"x"',
    'b"s" in 0..=4294967296, sum b"x"',
    'b"a" == true && b"a" in 1..=9, sum b"x"',
    'b"a" == true && b"x" == false, sum b"x"',
    'b"a" == true && b"s" in 2..=1, sum b"x"',
  ]) {
    assert.throws(() => compile("", declare("invalid", expression)), /invalid\.rt/);
  }
  const rule = declare("events", 'b"paid" == true, sum b"cents"');
  assert.throws(() => compile("", rule), /conflicting schema/);
  assert.throws(() => compile(""), /at least one schema/);
});

test("custom short keys and colliding eight-byte prefixes preserve first-field semantics", () => {
  const module = compile("",
    declare("tiny", 'b"y" == true, sum b"x"'),
    declare("shared", 'b"request_id" in 0..=4294967295, sum b"request_ms"'),
    declare("negative", 'b"hit" == false, sum b"size"'),
    declare("seven", 'b"enabled" == false, sum b"b"'));
  const api = bindEvents(module);
  assert.equal(api.capacity, bodyLimit);
  assert.throws(() => api.schema("missing"), /Unknown event schema/);
  for (const [schema, text, value] of [
    ["tiny", '{"y":true,"x":7}', 7],
    ["tiny", '{"x":7,"y":true}', 7],
    ["tiny", '{"y":false,"y":true,"x":1}', null],
    ["shared", '{"request_ms":42,"request_id":0}', 42],
    ["shared", '{"request_id":4294967295,"request_m":3,"request_ms":0}', 0],
    ["shared", '{"request_id":-0,"request_id":2,"request_ms":7}', null],
    ["shared", '{"request_id":9,"request_ms":12,"request_ms":23}', 12],
    ["shared", '{"request_id":1,"nested":[],"request_ms":7}', 7],
    ["negative", '{"hit":true,"hit":false,"size":42}', null],
    ["negative", '{"hit":false,"hit":true,"size":42}', 42],
    ["negative", '{"hit":false,"size":7}', 7],
    ["seven", '{"enabled":false,"b":2}', 2],
    ["seven", '{"enabled":true,"b":9}', null],
  ]) {
    const result = api.schema(schema).aggregate(Buffer.from(text));
    assert.deepEqual(result, { records: 1, matched: Number(value !== null), sum: value ?? 0 }, text);
  }
});

test("all predicates must match their first decoded root fields in any order", () => {
  const rule = declare("compound",
    'b"on" == true && b"request_id" in 0..=9 && b"request_ms" in 5..=4294967295, sum b"x"');
  const kernels = ["", "-generic", "-raw"].map(mode => bindEvents(compile(mode, rule)).schema("compound"));
  for (const [row, matched] of [
    ['{"on":true,"request_id":0,"request_ms":5,"x":7}', 1],
    ['{"request_ms":4294967295,"x":7,"request_id":9,"on":true}', 1],
    ['{"x":7,"request_id":9,"on":true,"on":false,"request_ms":5}', 1],
    ['{"on":true,"request_\\u0069d":0,"request_id":10,"request_ms":5,"x":7}', 1],
    ['{"on":true,"request_id":9,"nested":{"request_ms":5},"x":7}', 0],
    ['{"on":true,"request_id":9,"request_ms":4,"request_ms":5,"x":7}', 0],
    ['{"on":true,"request_id":10,"request_\\u0069d":0,"request_ms":5,"x":7}', 0],
    ['{"on":false,"on":true,"request_id":0,"request_ms":5,"x":7}', 0],
    ['{"on":true,"request_id":0,"request_ms":5,"x":7}!', 0],
  ]) {
    for (const kernel of kernels) {
      assert.deepEqual(kernel.aggregate(Buffer.from(row)), { records: 1, matched, sum: matched * 7 }, row);
    }
  }
});

const reports = new WebAssembly.Module(readFileSync("build/reports.wasm"));
const api = bindEvents(reports);
const modules = ["examples/reports/errors.rt", "examples/reports/misses.rt"];

test("Boolean and numeric rules agree with raw and general scanners across token boundaries", t => {
  assert.deepEqual(WebAssembly.Module.imports(reports), []);
  assert.equal(new WebAssembly.Instance(reports).exports.memory.buffer.byteLength, 65536);
  const raw = bindEvents(compile("-raw", ...modules));
  const generic = bindEvents(compile("-generic", ...modules));
  let checks = 0;
  for (const [name, key, amount, accepted, rejected] of [
    ["misses", "cached", "response_bytes", ["false"], ["true", "0", '"false"', "null"]],
    ["errors", "status", "duration_ms", ["500", "503", "599"],
      ["0", "499", "600", "500.0", "5e2", "-500", "0500", '"500"', "4294967296"]],
  ]) {
    const kernels = [api, raw, generic].map(instance => instance.schema(name));
    for (const filter of [...accepted, ...rejected]) {
      for (const token of ["0", "13", "4294967295", "4294967296", "01", "-0", "1e0", "1.0", "false", "[]"]) {
        const matched = accepted.includes(filter) && ["0", "13", "4294967295"].includes(token);
        const expected = { records: 1, matched: Number(matched), sum: matched ? Number(token) : 0 };
        const testKey = '"' + key + '":' + filter;
        const measure = '"' + amount + '":' + token;
        for (const row of [
          "{" + testKey + "," + measure + "}",
          "{" + measure + "," + testKey + "}",
          "{" + testKey + "," + measure + ',"' + key + '":' + accepted[0] + ',"' + amount + '":31}',
          "{" + testKey + "," + measure + ',"extra":[0,{"x":"雪"}]}',
          "{" + testKey.replace(key[0], "\\u00" + key.charCodeAt(0).toString(16)) + "," + measure + "}",
          "{" + testKey + "," + measure.replace(amount[0], "\\u00" + amount.charCodeAt(0).toString(16)) + "}",
          " {" + testKey.replace(":", " : ") + ", " + measure + "}\r",
        ]) {
          const bytes = Buffer.from(row);
          for (const kernel of kernels) assert.deepEqual(kernel.aggregate(bytes), expected, row);
          checks++;
        }
      }
    }
    const row = Buffer.from('{"' + key + '":' + accepted[0] + ',"' + amount + '":73,"tag":"ASCII"}\n');
    for (let i = 0; i < row.length; i++) {
      const original = row[i];
      for (let b = 0; b < 256; b++) {
        row[i] = b;
        const expected = kernels[2].prefix(row);
        for (let j = 0; j < 2; j++) assert.deepEqual(kernels[j].prefix(row), expected);
        checks++;
      }
      row[i] = original;
    }
  }
  t.diagnostic("Additional schema inputs: " + checks);
});

test("report routes resolve at startup and preserve the original event API", async () => {
  for (const path of ["/events", "/field"]) {
    assert.throws(() => createWorker(api, { [path]: "errors" }), /Reserved path/);
  }
  assert.throws(() => createWorker(api, { "/unknown": "absent" }), /Unknown event schema/);
  const app = createWorker(api, { "/custom": "misses" });
  const request = new Request("https://example.org/custom", {
    method: "POST", body: '{"cached":false,"response_bytes":11}',
  });
  assert.deepEqual(await (await app.fetch(request)).json(), { records: 1, matched: 1, sum: 11 });
});

test("workerd shares one module across concurrent streaming routes", async t => {
  const { createTestHarness } = await import("wrangler");
  const server = createTestHarness({ workers: [{ configPath: "./examples/reports/wrangler.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const post = (path, body) => fetch(new URL(path, url), { method: "POST", body });
  assert.equal((await post("/errors", "{}")).status, 404);
  assert.equal((await fetch(new URL("/http/errors", url))).status, 405);
  assert.equal((await post("/cache/misses", "x".repeat(bodyLimit + 1))).status, 413);
  const routes = ["/events", "/cache/misses", "/http/errors"];
  await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const count = 1024 + i;
    const row = JSON.stringify({
      ok: true, value: i, cached: false, response_bytes: i + 1, status: 501, duration_ms: i + 2,
    });
    const body = (row + "\r\n").repeat(count - 1) + row;
    const response = await post(routes[i % 3], body);
    assert.deepEqual(await response.json(), { records: count, matched: count, sum: count * (i + i % 3) });
    assert.equal(await (await post("/field?key=status", row)).text(), "501");
  }));
});
