import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTestHarness } from "wrangler";
import { bindReport, bodyLimit } from "../examples/events/binding.js";
import { latencyWorker } from "../examples/rason/http.js";
import { hybridInputs, statsInputs, nestedInputs } from "../bench/staging/stats.js";

const modules = [
  "latency", "latency-generic", "latency-hybrid", "rason", "rason-cache", "rason-numbers",
  "rason-both", "rason-small", "rason-mixed",
];
const parsers = modules.map(name => {
  const module = new WebAssembly.Module(readFileSync("build/" + name + ".wasm"));
  const rason = name.startsWith("rason");
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const api = new WebAssembly.Instance(module).exports;
  if (name === "rason-small" || name === "rason-mixed") assert.equal(api.memory.buffer.byteLength, 2 * 65536);
  if (!rason) assert.equal(api.memory.buffer.byteLength, 65536);
  const base = api.__input_base.value;
  const view = new DataView(api.memory.buffer, base);
  const validate = api[rason ? "rason::latency::valid_json" : "akashi::scan::valid_json"];
  const report = bindReport(module, "latency", rason ? "rason" : "akashi");
  assert.equal(report.capacity, bodyLimit);
  return {
    name,
    ...report,
    valid(input) {
      new Uint8Array(view.buffer, base + 32).set(input);
      view.setBigUint64(8, BigInt(base + 32), true);
      view.setBigUint64(16, BigInt(input.length), true);
      validate(base, base + 8);
      return view.getUint8(0) === 1;
    },
  };
});

const direct = parsers.find(parser => parser.name === "rason");
const hybrid = parsers.find(parser => parser.name === "latency-hybrid");
const mixedReport = parsers.find(parser => parser.name === "rason-mixed");
const empty = { records: 1, matched: 0, count: 0, sum: 0, min: null, max: null };
const hit = { records: 1, matched: 1, count: 1, sum: 7, min: 7, max: 7 };
const fields = '"cached":false,"status":200,"duration_ms":7';
const row = "{" + fields + "}";

test("Direct validates skipped fields and matches duplicate, numeric, escape, and depth policies", () => {
  for (const [text, valid, expected] of [
    [row, true, hit],
    ['{"cached":true,' + fields + '}', true, empty],
    ['{' + fields + ',"duration_ms":null}', true, hit],
    [String.raw`{"ca\u0063hed":false,"status":200,"duration\u005fms":7}`, true, hit],
    ['{' + fields + ',"x":[1,]}', false, empty],
    ['{' + fields + ',"x":"' + "\\ud800" + '"}', false, empty],
    [row.replace(":7", ":-0"), true, empty],
    [row.replace(":7", ":7.0"), true, empty],
    [row.replace(":7", ":7e0"), true, empty],
    [row.replace(":7", ":4294967295"), true,
      { ...hit, sum: 4294967295, min: 4294967295, max: 4294967295 }],
    [row.replace(":7", ":4294967296"), true, empty],
    ...[63, 64].map(n => ['{' + fields + ',"x":' + '{"x":'.repeat(n) + "0" + "}".repeat(n) + '}',
      n === 63, n === 63 ? hit : empty]),
    ...[63, 64].map(n => ['{' + fields + ',"x":' + "[".repeat(n) + "0" + "]".repeat(n) + '}',
      n === 63, n === 63 ? hit : empty]),
  ]) {
    const bytes = Buffer.from(text);
    for (const parser of parsers) {
      assert.equal(parser.valid(bytes), valid, text);
      assert.deepEqual(parser.aggregate(bytes), expected, text);
    }
  }
});

test("all parsers agree across byte edits and truncated UTF-8", t => {
  let checks = 0;
  const bytes = Buffer.from('{"雪":[1,"😀"],' + fields + ',"nested":{"id":null}}');
  function check(input) {
    const valid = parsers[0].valid(input);
    const result = parsers[0].aggregate(input);
    for (const parser of parsers.slice(1)) {
      assert.equal(parser.valid(input), valid, input.toString("hex"));
      assert.deepEqual(parser.aggregate(input), result, input.toString("hex"));
    }
    checks++;
  }
  for (let i = 0; i < bytes.length; i++) {
    check(bytes.subarray(0, i));
    const saved = bytes[i];
    for (let b = 0; b < 256; b++) {
      bytes[i] = b;
      check(bytes);
    }
    bytes[i] = saved;
  }
  t.diagnostic("Inputs checked " + checks);
});

test("prefix windows retain partial records and arena storage is reusable", () => {
  for (const { body, expected } of [statsInputs[0], nestedInputs[0]]) {
    const bytes = Buffer.from(body);
    const answer = JSON.parse(expected);
    for (const parser of parsers) {
      assert.deepEqual(parser.aggregate(bytes), answer);
      assert.deepEqual(parser.prefix(Buffer.from(body + row)), { ...answer, consumed: bytes.length });
    }
  }
  for (let size = 32; size <= 8192; size *= 2) {
    const key = ("\\t" + "x".repeat(15)).repeat(size / 16) + "\\t";
    const line = '{"' + key + '":0,' + fields + '}\n';
    const records = Math.floor(bodyLimit / line.length);
    const block = Buffer.from(line.repeat(records));
    for (const parser of parsers) {
      assert.deepEqual(parser.aggregate(block), { ...hit, records, matched: records, count: records, sum: 7 * records });
    }
  }
  const large = Buffer.from('{' + fields + ',"' + "\\u0078".repeat(5300) + '":0}');
  for (const parser of parsers.filter(parser => parser.name.startsWith("rason"))) {
    for (let i = 0; i < 32; i++) assert.deepEqual(parser.aggregate(large), hit);
  }
});

test("escaped keys stay inside the two-page arena even when the first escape comes late", () => {
  for (const escape of [String.raw`\t`, String.raw`\"`, String.raw`\\`, String.raw`\ud834\udd1e`]) {
    const prefix = '{"' + "雪".repeat(6000);
    const end = '":1,' + fields + '}';
    const padding = "z".repeat(bodyLimit - Buffer.byteLength(prefix + escape + end));
    for (const key of [prefix + padding + escape, prefix + escape + padding]) {
      const input = Buffer.from(key + end);
      assert.equal(input.length, bodyLimit);
      for (const parser of parsers) {
        assert.deepEqual(parser.aggregate(input), hit);
        assert.deepEqual(parser.aggregate(Buffer.from(key + "\\")), empty);
        assert.deepEqual(parser.aggregate(Buffer.from(row)), hit);
      }
    }
  }
});

test("window hints require exact keys across malformed rows, collisions, and reordered headers", () => {
  const lines = [
    row, '{"cached":false,"status":200,"duration_ms":', row,
    '{"duration_ms":7,"status":200,"cached":false}',
    '{"cached":false,"status":200,"duration_mx":7}',
    '{"cached":false,"status":200,"duration_ms" 7}',
    '{"cached":false,"status":200,"duration_ms":7}false',
    String.raw`{"ca\u0063hed":false,"status":200,"duration_ms":7}`,
    '{"cached":true,"cached":false,"status":200,"duration_ms":7}',
    '{ "cached" : false, "status" : 200, "duration_ms" : 7 }',
    '{"a":1,"b":2,"c":3,"d":4,"e":5,"f":6,"g":7,"h":8,' + fields + '}',
  ];
  for (const order of [lines, [...lines].reverse()]) {
    const block = Buffer.from((order.join("\n") + "\n").repeat(16));
    const expected = { ...hit, records: 16 * lines.length, matched: 96, count: 96, sum: 672 };
    for (const parser of parsers) {
      assert.deepEqual(parser.aggregate(block), expected);
      assert.deepEqual(parser.prefix(Buffer.concat([block, Buffer.from(row)])),
        { ...expected, consumed: block.length });
      assert.deepEqual(parser.aggregate(Buffer.from('{"cached":false}')), empty);
    }
  }
});

test("integer arrays reject empty elements and leading zeros at every SIMD offset", t => {
  let cases = 0;
  function check(text, valid) {
    const bytes = Buffer.from(text);
    for (const parser of parsers) {
      assert.deepEqual(parser.aggregate(bytes), valid ? hit : empty, text);
    }
    cases++;
  }
  // Place the array before or after the matched fields so its closer can
  // land either inside a SIMD block or in the scalar tail.
  for (let width = 1; width <= 96; width++) {
    const digits = "9".repeat(width);
    for (const [suffix, valid] of [
      [",0,10,100", true], [",0", true], [",", false], [",,1", false],
      [",00", false], [",01", false], [",0,01", false], [",1 2", false],
      [",1.5,-2,0e+2", true], [",0, null, [2], true", true],
      [",   ", false], [",  ,0", false], [",00,false", false], [",0,false", true],
      [",0e", false], [",+1", false], [",1.", false], [",\t0", true],
      ["", true], [",0,-0", true], [",1,2\0", false],
    ]) {
      const value = "[" + digits + suffix + "]";
      check('{"x":' + value + ',' + fields + '}', valid);
      check('{' + fields + ',"x":' + value + '}', valid);
    }
  }
  for (const [value, valid] of [
    ["[]", true], ["[,1]", false], ["[01]", false], ["[1]0", false],
    ["[0]null", false], ["[0,1", false], ["[1,2,3]]", false],
    ["[" + "1,".repeat(16000) + "0]", true],
    ["[" + "1,".repeat(16000) + "00]", false],
  ]) check('{"x":' + value + ',' + fields + '}', valid);
  t.diagnostic("Array cases checked " + cases);
});

test("signed decimals, exponents, and mixed runs resume only at a validated separator", t => {
  let cases = 0;
  function check(body, valid) {
    for (const text of ['{"x":[' + body + '],' + fields + '}', '{' + fields + ',"x":[' + body + ']}']) {
      const input = Buffer.from(text);
      const expected = valid ? hit : empty;
      assert.deepEqual(direct.aggregate(input), expected, text);
      assert.deepEqual(mixedReport.aggregate(input), expected, text);
      assert.deepEqual(hybrid.aggregate(input), expected, text);
      cases++;
    }
  }
  for (let width = 1; width <= 70; width++) {
    const digits = "1".repeat(width);
    for (const value of ["0", "-0", "-0.01", "-1.23", "1.0e+42", "0E-1",
      "true", "null", '"z,]"', '{"a":[0.1,-2]}', " [[], -5] "]) {
      check(digits + "," + value + ",-3.4,0.002," + digits, true);
    }
    for (const value of ["00", "-00", "-.1", "--1", "-", "+2", "01.0", "-01.4", "1.",
      "1..2", "1.2.3", "0.1-2", "1e-", "1e.0", "1e2.5", "[1,]", "falsex", ""]) {
      check(digits + "," + value + ",-2.3,4," + digits, false);
    }
    check("-0." + digits + "." + digits, false);
    check("-" + digits + ".0e-7,2,3,[],1.0," + digits, true);
    check(digits + ",-0." + digits + ",", false);
  }
  // Compare short token combinations to JSON.parse inside a numeric run.
  function visit(prefix, left) {
    const body = "1.2,3,-0," + prefix + ",0,1.2,3,4,5,6,7,8,9,10,11,12,13";
    let valid = true;
    try { JSON.parse("[" + body + "]"); } catch { valid = false; }
    check(body, valid);
    if (left) for (const ch of "01-.,e+") visit(prefix + ch, left - 1);
  }
  visit("", 4);
  // Padding leaves the malformed token in a full vector even at the end.
  for (const tail of ["00", "1.3.4", "--4", "-0.", "5e-", ","]) {
    check("0.1,".repeat(8000) + tail + " ".repeat(36), false);
  }
  t.diagnostic("Mixed cases checked " + cases);
});

test("numeric runs hand off mixed values and parent delimiters at every SIMD offset", t => {
  let cases = 0;
  function check(body, valid) {
    const array = "[" + body + "]";
    for (const text of ['{"x":' + array + ',' + fields + '}', '{' + fields + ',"x":' + array + '}']) {
      const input = Buffer.from(text);
      for (const parser of [parsers[0], hybrid]) {
        assert.equal(parser.valid(input), valid, text);
        assert.deepEqual(parser.aggregate(input), valid ? hit : empty, text);
      }
      cases++;
    }
    assert.equal(hybrid.valid(Buffer.from(array)), valid, array);
  }
  for (let lane = 0; lane < 32; lane++) {
    const padding = " ".repeat(lane);
    const run = "1e+2, -0.23E-004,\t".repeat(5) + padding;
    for (const prefix of ["", "1,2,3,", "false,", "[1],"]) {
      for (const suffix of ["0", "true", '"a,]雪"', '{"id":[3]}', "1e-2, [false], " + run + "4"]) {
        check(prefix + run + suffix, true);
      }
      for (const suffix of ["", ",1", "1e+", "00", "1 2", "0]0", "1,   ", "1e-,false", "1.,{}"]) {
        check(prefix + run + suffix, false);
      }
    }
    const spaces = " ".repeat(64 + lane);
    check(spaces, true);
    check("1," + spaces, false);
    check("false," + spaces, false);
    check("8,".repeat(64) + run + "0" + spaces, true);
  }
  t.diagnostic("Numeric handoffs checked " + cases);
});

test("mixed array byte edits agree with the original decoder across multiple vector blocks", t => {
  const run = "-0.01,9.843,23,-5,".repeat(3);
  const text = '{"x":[' + run + 'true,null,"z,]",[0.1],{"k":1},' + run + '5e-7,-2.4],' + fields + '}';
  const bytes = Buffer.from(text);
  const end = text.indexOf('],"cached"');
  let checked = 0;
  for (let i = text.indexOf("["); i <= end; i++) {
    const original = bytes[i];
    for (let value = 0; value < 256; value++) {
      bytes[i] = value;
      const expected = direct.aggregate(bytes);
      const where = "offset " + i + " byte " + value;
      assert.deepEqual(mixedReport.aggregate(bytes), expected, where);
      assert.deepEqual(hybrid.aggregate(bytes), expected, where);
      assert.equal(hybrid.valid(bytes), direct.valid(bytes), where);
      checked++;
    }
    bytes[i] = original;
  }
  t.diagnostic("Mixed byte edits checked " + checked);
});

test("hybrid preserves the depth budget, UTF-8 checks and grammar after numeric runs", () => {
  const prefix = "-0.02,17,0,".repeat(8);
  for (const [value, valid] of [
    ["[" + prefix + "]", false],
    ["[" + prefix + "  ]", false],
    ["[" + prefix + "true," + prefix + "1.23e-45]", true],
    ["[" + prefix + "true," + prefix + "1.23e-]", false],
    ["[" + prefix + '"x,]",' + prefix + "0]", true],
    ["[" + prefix + "0]true", false],
    ["[" + prefix + "0]", true],
    ...[63, 64].map(n => ["[".repeat(n) + prefix + "0" + "]".repeat(n), n === 63]),
  ]) {
    for (const key of ['"x":', String.raw`"\u0078" : `]) {
      const input = Buffer.from("{" + key + value + "," + fields + "}");
      assert.equal(hybrid.valid(input), valid, value);
      assert.deepEqual(hybrid.aggregate(input), valid ? hit : empty, value);
    }
  }
  const invalid = Buffer.concat([Buffer.from('{"x":[' + prefix + '"'), Buffer.of(0xff),
    Buffer.from('",' + prefix + "0]," + fields + "}")]);
  assert.equal(hybrid.valid(invalid), false);
  assert.deepEqual(hybrid.aggregate(invalid), empty);
});

test("the Worker accepts a full line when LF arrives in the next chunk", async () => {
  const module = new WebAssembly.Module(readFileSync("build/rason.wasm"));
  const worker = latencyWorker(module, "rason");
  const path = "https://example.test/http/latency";
  assert.equal((await worker.fetch(new Request(path + "/"))).status, 404);
  const get = await worker.fetch(new Request(path));
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("Allow"), "POST");
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from(row.padEnd(bodyLimit)));
      controller.enqueue(Buffer.from("\n" + row));
      controller.close();
    },
  });
  const response = await worker.fetch(new Request(path, { method: "POST", body, duplex: "half" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ...hit, records: 2, matched: 2, count: 2, sum: 14 });
});

for (const config of ["wrangler", "wrangler.batch", "wrangler.mixed"]) {
  test(config + " streams concurrent reports and enforces the shared per-line limit in workerd", async t => {
    const configPath = "./examples/rason/" + config + ".jsonc";
    const server = createTestHarness({ workers: [{ configPath }] });
    t.after(() => server.close());
    const { url } = await server.listen();
    const path = new URL("/http/latency", url);
    assert.equal((await fetch(url)).status, 404);
    assert.equal((await fetch(path)).status, 405);
    const post = body => fetch(path, { method: "POST", body });
    assert.equal((await post(" ".repeat(bodyLimit + 1))).status, 413);
    const numbers = JSON.stringify(Array.from({ length: 128 }, (_, i) => i));
    const block = '{"x":' + numbers + ',' + fields + '}\n' +
      '{"x":[1,00],' + fields + '}\n' + '{"x":[1,false],' + fields + '}\n';
    const mixed = {
      body: block.repeat(512),
      expected: JSON.stringify({ ...hit, records: 1536, matched: 1024, count: 1024, sum: 7168 }),
    };
    const run = "-0.12,93,-0,".repeat(12);
    const decimals = {
      body: ('{"x":[' + run + 'null,1e-10,{"a":[0.1]},' + run + '-0.5],' + fields + '}\n' +
        '{"x":[' + run + '-01.9],' + fields + '}\n').repeat(512),
      expected: JSON.stringify({ ...hit, records: 1024, matched: 512, count: 512, sum: 3584 }),
    };
    await Promise.all([...statsInputs, ...nestedInputs, mixed, decimals].map(async ({ body, expected }) => {
      const response = await post(body);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), JSON.parse(expected));
    }));
  });
}

test("both one-page latency Workers return exact staging responses", async () => {
  for (const name of ["latency", "latency-hybrid"]) {
    const module = new WebAssembly.Module(readFileSync("build/" + name + ".wasm"));
    const worker = latencyWorker(module, "akashi");
    for (const { path, body, expected } of hybridInputs) {
      const request = new Request("https://test" + path, {
        method: "POST", body, headers: { "Content-Length": String(Buffer.byteLength(body)) },
      });
      const response = await worker.fetch(request);
      assert.equal(response.status, 200);
      assert.equal(await response.text(), expected);
    }
  }
});
