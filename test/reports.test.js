import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { bindEvents, bodyLimit } from "../examples/events/binding.js";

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
    ["seven", '{"enabled":false,"b":2}', 2],
    ["seven", '{"enabled":true,"b":9}', null],
  ]) {
    const result = api.schema(schema).aggregate(Buffer.from(text));
    assert.deepEqual(result, { records: 1, matched: Number(value !== null), sum: value ?? 0 }, text);
  }
});
