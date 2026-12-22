import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { bindEvents, bindReport, bodyLimit } from "../examples/events/binding.js";
import { createWorker } from "../examples/events/fetch.js";
import { aggregateStream } from "../examples/events/stream.js";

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
    'b"s" == true && b"s" == false, count',
    'b"" == true, count', 'b"x" == false, min b""', 'b"id" == true, max b"id"',
  ]) {
    assert.throws(() => compile("", declare("invalid", expression)), /invalid\.rt/);
  }
  const rule = declare("events", 'b"paid" == true, sum b"cents"');
  assert.throws(() => compile("", rule), /conflicting schema/);
  assert.throws(() => compile(""), /at least one schema/);
});

test("31 predicates fit beside the rejection bit and a 32nd fails at compile time", () => {
  const keys = Array.from({ length: 31 }, (_, i) => "k" + i);
  const conditions = keys.map(key => 'b"' + key + '" == true').join(" && ");
  const rule = declare("many", conditions + ", count");
  const kernel = bindEvents(compile("-raw", rule)).schema("many");
  const row = Object.fromEntries(keys.map(key => [key, true]));
  const body = [row, { ...row, k30: false }, { ...row, k30: null, nested: [] }].map(r => JSON.stringify(r));
  assert.deepEqual(kernel.aggregate(Buffer.from(body.join("\n"))), { records: 3, matched: 1, count: 1 });
  const overflow = declare("overflow", conditions + ' && b"extra" == true, count');
  assert.throws(() => compile("-raw", overflow), /schema::minimum/);
});

test("bindings reject unknown operation codes at registration", () => {
  const path = join(dir, "unknown.rt");
  writeFileSync(path, [
    "#![dialect(Rattle)]",
    "pub fn operation() -> u32 { 5 }",
    "pub fn aggregate() -> u32 { 0 }",
    "pub fn prefix() -> u32 { 0 }",
  ].join("\n"));
  assert.throws(() => bindEvents(compile("-raw", path)).schema("unknown"), /Unknown aggregation/);
});

test("custom short keys and colliding eight-byte prefixes preserve first-field semantics", () => {
  const module = compile("",
    declare("tiny", 'b"y" == true, sum b"x"'),
    declare("zero", 'b"x" in 0..=0, count'),
    declare("shared", 'b"request_id" in 0..=4294967295, sum b"request_ms"'),
    declare("negative", 'b"hit" == false, sum b"size"'),
    declare("seven", 'b"enabled" == false, sum b"b"'));
  const api = bindEvents(module);
  assert.equal(api.capacity, bodyLimit);
  assert.throws(() => api.schema("missing"), /Unknown event schema/);
  assert.deepEqual(api.schema("zero").aggregate(Buffer.from('{"x":0}\n{"x":-0}\n{"x":1}')),
    { records: 3, matched: 1, count: 1 });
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
const modules = ["errors", "misses", "outages", "fastest", "slowest", "latency"].map(name => "examples/reports/" + name + ".rt");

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
  }
  for (const [name, seed] of [
    ["misses", '{"cached":false,"response_bytes":73,"tag":"ASCII"}'],
    ["errors", '{"status":500,"duration_ms":73,"tag":"ASCII"}'],
    ["outages", '{"status":599,"cached":false}'],
    ["fastest", '{"duration_ms":4294967295,"status":299}'],
    ["latency", '{"tags":[1,2],"cached":false,"status":200,"duration_ms":4}'],
    ["latency", '{"status":201,"meta":{"status":500,"x":"雪"},"duration_ms":3,"cached":false}'],
    ["latency", '{"cached":false,"status":201,"duration_ms":7,"tags":[1,{"x":"\\u1234"}]}'],
    ["latency", '{"duration_ms":8,"\\u0063ached":false,"status":200,"duration_ms":1}'],
    ["latency", '{"cached":false,"duration_ms":4294967295,"status":201}'],
    ["slowest", '{"duration_ms":0,"status":200,"cached":false}'],
  ]) {
    const kernels = [api, raw, generic].map(instance => instance.schema(name));
    const row = Buffer.from(seed + "\n");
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

test("a scanner handoff preserves root depth, first fields, and incomplete numeric tokens", () => {
  const kernel = api.schema("latency");
  const selected = '"cached":false,"status":200,"duration_ms":7';
  const check = (row, match) => {
    const expected = { records: 1, matched: +match, count: +match, sum: match ? 7 : 0,
      min: match ? 7 : null, max: match ? 7 : null };
    assert.deepEqual(kernel.aggregate(Buffer.from(row)), expected, row);
  };
  for (const gap of ["", " ", "\t".repeat(33)]) {
    check("{" + selected + "," + gap + "}", false);
    check("{" + selected + "," + gap + '"a":[1,]}', false);
    check("{" + selected + "," + gap + '"a":[1,2]}!', false);
    check("{" + selected + "," + gap + '"a":[1,2],"duration_ms":1}', true);
    check("{" + selected + "," + gap + '"a":-0.12e+1}', true);
  }
  for (const suffix of [".0", "e0", "E+0", "e-", "x"]) {
    check('{"status":200' + suffix + ',"tags":[],' + selected + '}', false);
    check('{"duration_ms":7' + suffix + ',"tags":[],' + selected + '}', false);
  }
  for (const depth of [63, 64]) {
    const nested = "[".repeat(depth) + "0" + "]".repeat(depth);
    check("{" + selected + ',"a":' + nested + "}", depth === 63);
    check('{"status":200,"a":' + nested + ',"status":500,"duration_ms":7,"cached":false}', depth === 63);
  }
  check('{"cached":false,"duration_ms":7,"\\u0063ached":true,"st\\u0061tus":200}', true);
  check('{"status":200,"a":{"cached":false},"duration_ms":7}', false);
  check('{"cached":false,"duration_ms":7,"a":[{"status":200}]}', false);
  check('{"cached":false,"a":"雪","status":200,"duration_ms":7}', true);
  check("{" + selected + ',"a":"\\ud800"}', false);
});

test("counts need no measure and extrema ignore invalid or missing first values", () => {
  const rows = [
    '{"status":500,"cached":false}',
    '{"c\\u0061ched":false,"status":599,"duration_ms":null,"more":[]}',
    '{"status":500,"cached":true,"cached":false}',
    '{"status":500,"cached":false}!',
    '{"status":200,"cached":false,"duration_ms":-1,"duration_ms":42}',
    '{"status":201,"cached":false}',
    '{"status":201,"cached":false,"duration_ms":4294967296}',
    '{"status":299,"cached":false,"duration_ms":4294967295}',
    '{"status":299,"cached":true,"duration_ms":0}',
    '{"duration_ms":7,"status":200,"cached":false,"note":"雪"}',
  ];
  for (const [name, expected] of [
    ["outages", { records: 10, matched: 2, count: 2 }],
    ["fastest", { records: 10, matched: 3, min: 0 }],
    ["latency", { records: 10, matched: 2, count: 2, sum: 4294967302, min: 7, max: 4294967295 }],
    ["slowest", { records: 10, matched: 2, max: 4294967295 }],
  ]) {
    const kernel = api.schema(name);
    assert.deepEqual(kernel.aggregate(Buffer.from(rows.join("\n"))), expected);
    assert.deepEqual(bindReport(reports, name).aggregate(Buffer.from(rows.join("\n"))), expected);
    const block = Buffer.from(rows.join("\n") + "\n");
    assert.deepEqual(kernel.prefix(Buffer.concat([block, Buffer.from("{}")])), { ...expected, consumed: block.length });
  }
});

test("stats preserves descriptors across field lookups, partial windows, and empty matches", async () => {
  const stats = api.schema("latency");
  const row = n => JSON.stringify({ cached: false, duration_ms: n, status: 201 });
  const empty = { records: 0, matched: 0, count: 0, sum: 0, min: null, max: null };
  assert.deepEqual(await (await aggregateStream(null, stats)).json(), empty);
  assert.deepEqual(stats.aggregate(Buffer.from(row(null))), { ...empty, records: 1 });
  assert.deepEqual(stats.prefix(Buffer.from(row(0))), { ...empty, consumed: 0 });
  const key = "k".repeat(256);
  const line = row(0).padEnd(bodyLimit) + "\n";
  const expected = { records: 1, matched: 1, count: 1, sum: 0, min: 0, max: 0 };
  assert.deepEqual(stats.prefix(Buffer.from(line)), { ...expected, consumed: line.length });
  assert.equal(api.field(Buffer.from(JSON.stringify({ [key]: 1 })), key).status, 200);
  assert.deepEqual(stats.aggregate(Buffer.from(row(0))), expected);
  assert.deepEqual(api.aggregate(Buffer.from('{"ok":true,"value":3}')), { records: 1, matched: 1, sum: 3 });
  const gap = "{}\n".repeat(bodyLimit);
  const body = [row(7), gap + row(3), gap + row(4294967295), gap + row(4)].join("\n");
  const result = await aggregateStream(new Response(body).body, stats);
  assert.deepEqual(await result.json(),
    { records: bodyLimit * 3 + 4, matched: 4, count: 4, sum: 4294967309, min: 3, max: 4294967295 });
  const oversized = new Response(line + "x".repeat(bodyLimit + 1)).body;
  assert.equal((await aggregateStream(oversized, stats)).status, 413);
});

test("stats streams exact sums above the JS safe integer range", async () => {
  const line = '{"status":200,"cached":false,"duration_ms":4294967295}\n';
  const block = Buffer.from(line.repeat(1024));
  let remaining = 2048;
  const body = new ReadableStream({
    pull(controller) {
      if (remaining-- > 0) controller.enqueue(block);
      else {
        controller.enqueue(Buffer.from(line));
        controller.close();
      }
    },
  });
  const response = await aggregateStream(body, api.schema("latency"));
  const sum = (2097153n * 4294967295n).toString();
  assert.equal(await response.text(), '{"records":2097153,"matched":2097153,"count":2097153,"sum":' +
    sum + ',"min":4294967295,"max":4294967295}');
});

test("streaming reductions skip empty windows and keep extrema from either end", async () => {
  const row = n => JSON.stringify({ status: 200, cached: false, duration_ms: n });
  const gap = "{}\n".repeat(bodyLimit);
  for (const [name, key, winner, other] of [
    ["fastest", "min", 0, 11],
    ["slowest", "max", 4294967295, 11],
  ]) {
    const kernel = api.schema(name);
    for (const body of [null, gap]) {
      const response = await aggregateStream(body && new Response(body).body, kernel);
      assert.deepEqual(await response.json(), { records: body ? bodyLimit : 0, matched: 0, [key]: null });
    }
    for (const [first, last] of [[winner, other], [other, winner]]) {
      const body = row(first) + "\n" + gap + row(last);
      const response = await aggregateStream(new Response(body).body, kernel);
      assert.deepEqual(await response.json(), { records: bodyLimit + 2, matched: 2, [key]: winner });
    }
  }
  const kernel = api.schema("outages");
  const line = '{"status":503,"cached":false}\n';
  const response = await aggregateStream(new Response(line.repeat(3000)).body, kernel);
  assert.deepEqual(await response.json(), { records: 3000, matched: 3000, count: 3000 });
  assert.deepEqual(await (await aggregateStream(null, kernel)).json(), { records: 0, matched: 0, count: 0 });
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

async function checkReportWorker(t, configPath) {
  const { createTestHarness } = await import("wrangler");
  const server = createTestHarness({ workers: [{ configPath }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const post = (path, body) => fetch(new URL(path, url), { method: "POST", body });
  assert.equal((await post("/errors", "{}")).status, 404);
  assert.equal((await fetch(new URL("/http/errors", url))).status, 405);
  assert.equal((await post("/cache/misses", "x".repeat(bodyLimit + 1))).status, 413);
  assert.equal((await post("/http/uncached-errors", '{"status":500,"cached":false}\n' + "x".repeat(bodyLimit + 1))).status, 413);
  assert.deepEqual(await (await post("/http/fastest", "{}")).json(), { records: 1, matched: 0, min: null });
  const latency = '{"status":200,"cached":false,"duration_ms":3}\n'.repeat(2048);
  assert.deepEqual(await (await post("/http/latency", latency)).json(),
    { records: 2048, matched: 2048, count: 2048, sum: 6144, min: 3, max: 3 });
  const routes = [
    ["/events", "sum"], ["/cache/misses", "sum"], ["/http/errors", "sum"],
    ["/http/uncached-errors", "count"], ["/http/fastest", "min"], ["/http/slowest-uncached", "max"],
  ];
  await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const count = 1024 + i;
    const index = i % routes.length;
    const [path, operation] = routes[index];
    const status = index >= 4 ? 201 : 501;
    const row = JSON.stringify({
      ignored: [...Array(12).fill(-0.1), { labels: ["x,]", false] }, ...Array(10).fill(23)],
      ok: true, value: i, cached: false, response_bytes: i + 1, status, duration_ms: i + 2,
    });
    const last = JSON.stringify({ cached: false, status, duration_ms: i });
    const body = (row + "\r\n").repeat(count - 1) + (index >= 4 ? last : row);
    const response = await post(path, body);
    const expected = [count * i, count * (i + 1), count * (i + 2), count, i, i + 2];
    assert.deepEqual(await response.json(), { records: count, matched: count, [operation]: expected[index] });
    assert.equal(await (await post("/field?key=status", row)).text(), String(status));
  }));
}

test("workerd shares one module across concurrent streaming routes", t =>
  checkReportWorker(t, "./examples/reports/wrangler.jsonc"));

test("the one-page hybrid Worker runs every report without host imports", async t => {
  const file = "build/reports-hybrid.wasm";
  execFileSync("bash", ["tools/json.sh", "--schemas-hybrid", file, ...modules]);
  const module = new WebAssembly.Module(readFileSync(file));
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.equal(new WebAssembly.Instance(module).exports.memory.buffer.byteLength, 65536);
  await checkReportWorker(t, "./examples/reports/wrangler.hybrid.jsonc");
});

test("hybrid literal runs retain separators, full spellings, and the final value", t => {
  const hybrid = bindReport(compile("-hybrid", "examples/reports/latency.rt"), "latency");
  const original = api.schema("latency");
  const fields = '"cached":false,"status":200,"duration_ms":7';
  const run = "true,0,false,1,null,9,".repeat(4);
  const accepted = { records: 1, matched: 1, count: 1, sum: 7, min: 7, max: 7 };
  const rejected = { records: 1, matched: 0, count: 0, sum: 0, min: null, max: null };
  for (const tail of ["false", "true", "0", "null", "{}", "-2.3e+5", '"x,]"', "[null]", "1,2,3"]) {
    for (let padding = 0; padding < 32; padding++) {
      const input = Buffer.from("{" + fields + ',"x":[' + run + tail + "]}" + " ".repeat(padding));
      assert.deepEqual(hybrid.aggregate(input), accepted);
    }
  }
  for (const tail of ["", ",0", "00", "fals", "falsE", "truee", "nul", "null,", "0false", "1]", "null\0"]) {
    const input = Buffer.from('{"x":[' + run + tail + '],' + fields + "}");
    assert.deepEqual(hybrid.aggregate(input), rejected);
  }
  const bytes = Buffer.from('{"x":[' + run + 'false,0,1],' + fields + "}");
  const end = bytes.indexOf("]");
  let cases = 0;
  for (let i = bytes.indexOf("["); i <= end; i++) {
    const saved = bytes[i];
    for (let b = 0; b < 256; b++) {
      bytes[i] = b;
      assert.deepEqual(hybrid.aggregate(bytes), original.aggregate(bytes), "offset " + i + " byte " + b);
      cases++;
    }
    bytes[i] = saved;
  }
  t.diagnostic("Literal byte edits checked " + cases);
});
