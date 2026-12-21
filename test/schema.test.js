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
