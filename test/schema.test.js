import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bindEvents, bodyLimit } from "../examples/events/binding.js";
import { inputs } from "../bench/staging/client.js";
import { cases } from "../bench/events/cases.js";

execFileSync("bash", ["tools/json.sh", "--events-generic"]);
const load = path => bindEvents(new WebAssembly.Module(readFileSync(path)));
const generic = load("build/events-generic.wasm");
const candidate = load("build/events.wasm");

test("event specialization preserves totals across single-byte mutations and truncations", t => {
  let checked = 0;
  for (const row of [
    '{"ok":true,"value":0}',
    '{"ok":false,"value":1,"ok":true}',
    '{"value":4294967295,"ok":true,"value":1}',
    '{"tag":"a,b","ok":true,"value":42,"n":0,"x":""}\r',
    inputs.find(i => i.label === "16KiB").body.split("\n")[0],
  ]) {
    const bytes = Buffer.from(row);
    for (let i = 0; i < bytes.length; i++) {
      const cut = bytes.subarray(0, i);
      assert.deepEqual(candidate.aggregate(cut), generic.aggregate(cut));
      const original = bytes[i];
      for (let value = 0; value < 256; value++) {
        bytes[i] = value;
        assert.deepEqual(candidate.aggregate(bytes), generic.aggregate(bytes), `${row} at ${i} = ${value}`);
        checked++;
      }
      bytes[i] = original;
    }
  }
  t.diagnostic(`Event byte mutations: ${checked}`);
});

test("nested members preserve root boundaries and UTF-8 across SIMD blocks", t => {
  let checks = 0;
  const check = (bytes, match) => {
    const expected = { records: 1, matched: Number(match), sum: match ? 42 : 0 };
    assert.deepEqual(generic.aggregate(bytes), expected, bytes.toString());
    assert.deepEqual(candidate.aggregate(bytes), expected, bytes.toString());
    checks++;
  };
  for (let align = 0; align < 32; align++) {
    const prefix = '{"ok":true,' + " ".repeat(align) + '"ignored":';
    const suffix = ',"ok":false,"value":42,"last":{"value":0}}';
    for (const size of [30, 31, 32, 33, 63, 64, 65, 96]) {
      const digits = "1".repeat(size);
      for (const [token, valid] of [
        ["[" + digits + "]", true], ["[" + digits + ",]", false],
        ["[" + digits + ",{}]", true], ["[" + digits + "}", false],
        ['{"value":"' + digits + '雪","ok":false}', true],
        ['[{"a":"' + digits + '\\ud83d\\ude00"}]', true],
        ['["' + digits + '\\ud83d"]', false],
      ]) {
        check(Buffer.from(prefix + token + suffix), valid);
      }
    }
    for (const token of ['{"a":"雪"}', '[1,"雪"]', '["}]",{"x":"雪"}]']) {
      const row = Buffer.from(prefix + token + suffix);
      check(row, true);
      row[row.indexOf("雪") + 1] = 255;
      check(row, false);
    }
    for (const token of ["[]", "{}", "[0,1]", '{"x":[1,2]}', '["a","]"]']) {
      check(Buffer.from(prefix + token + suffix), true);
      check(Buffer.from(prefix + token + "]" + suffix), false);
      check(Buffer.from(prefix + token + suffix.slice(1)), false);
    }
  }
  const row = Buffer.from('{"ok":true,"data":[0,{"key":"\\u00e9","a":["雪"]}],"value":42}');
  for (let cut = 1; cut < row.length; cut++) check(row.subarray(0, cut), false);
  t.diagnostic("Nested field inputs: " + checks);
});

test("compact containers agree with the scanner for every one-byte edit", t => {
  let checks = 0;
  for (const value of [
    '[0,1,23,"a,]b",""]', '{"ok":0,"value":"}","":9}', '[123456789012345678901234567890]',
    '["a]b","' + "x".repeat(32) + '"]', '{"a":"\\u0061","b":[true]}',
  ]) {
    const prefix = '{"ok":true,"x":';
    const row = Buffer.from(prefix + value + ',"value":42}');
    const end = prefix.length + value.length;
    for (let i = prefix.length; i <= end; i++) {
      const original = row[i];
      for (let b = 0; b < 256; b++) {
        row[i] = b;
        assert.deepEqual(candidate.aggregate(row), generic.aggregate(row), value + " at " + i + " = " + b);
        checks++;
      }
      row[i] = original;
    }
  }
  t.diagnostic("Compact container edits: " + checks);
});

test("specialized and generic windows agree on partial lines, rejected rows, and fallback syntax", () => {
  const rows = [
    '  { "ok" : true, "value" : 5 } ', '{"ok": true,"value": 42}', '{"ok":0,"ok":true,"value":3}',
    '{"value" : 1,"value":2,"ok":true}', '{"ok":true,"value":6,"z":1.5e2}',
    '{"ok":true,"value":1,"n":' + "9".repeat(1000) + "}",
    '{"ok":true,"value":1,"s":"' + "a".repeat(bodyLimit - 30) + '"}',
    "", "true", "{}", "[]", '{"ok":true,"value":1,"ok":false}',
    '{"ok":true,"value":1,"value":-1}', '{"ok":true,"value":-1,"value":1}',
    '{"value":7,"ok":false,"ok":true}', '{"ok": "true","value":1}',
    '{"ok":true,"value":17,"tag":"😀雪"}', '{"ok":true,"value":9} trailing',
    '{"ok":true,"value":4,"data":"\\ud800"}', '{"ok":true,"value":4,"data":"\\ud800\\udc00"}',
    '{"ok":true,"value":8,"x":true,"n":null}', '{"ok":true,"value":0,"z":01}',
    '{"ok":true,"value":13,"\\u006fk":false}', '{"\\u006fk":false,"ok":true,"value":8}',
    '{"ok":true,"v\\u0061lue":2,"value":42}', '{"ok":true,"value":6,"missing":}',
    '{"ok":true,"value":3,"a":' + "[".repeat(63) + "0" + "]".repeat(63) + "}",
    '{"ok":true,"value":3,"a":' + "[".repeat(64) + "0" + "]".repeat(64) + "}",
  ];
  for (const token of ["0", "00", "-0", "1.0", "1e0", "4294967295", "4294967296", "9".repeat(100)]) {
    rows.push(`{"ok":true,"value":${token}}`, `{"value":${token},"ok":true}`);
  }
  const corpus = rows.join("\n") + "\n" + cases.filter(c => c.path === "/events").map(c => c.body).join("");
  const bytes = Buffer.from(corpus);
  for (let i = 0; i < bytes.length; i += 997) {
    const part = bytes.subarray(i, i + bodyLimit);
    assert.deepEqual(candidate.aggregate(part), generic.aggregate(part));
    assert.deepEqual(candidate.prefix(part), generic.prefix(part));
  }
  for (const row of rows) {
    const data = Buffer.from(row);
    assert.deepEqual(candidate.aggregate(data), generic.aggregate(data), row);
  }
});

test("trailing JSON whitespace validates every lane and scalar tail after the object", () => {
  const row = '{"ok":true,"value":42}';
  for (const size of [0, 1, 7, 8, 9, 15, 16, 31, 32, 33, 63, 64, 65, 129]) {
    const bytes = Buffer.from(row + " ".repeat(size));
    assert.deepEqual(candidate.aggregate(bytes), { records: 1, matched: 1, sum: 42 });
    for (let pos = row.length; pos < bytes.length; pos++) {
      for (const byte of [0, 9, 10, 11, 12, 13, 33, 125, 255]) {
        bytes[pos] = byte;
        assert.deepEqual(candidate.aggregate(bytes), generic.aggregate(bytes), [size, pos, byte].join("/"));
      }
      bytes[pos] = 32;
    }
  }
  const full = Buffer.from(row.padEnd(bodyLimit));
  assert.equal(candidate.aggregate(full).sum, 42);
  full[bodyLimit - 1] = 0;
  assert.equal(candidate.aggregate(full).sum, 0);
});
