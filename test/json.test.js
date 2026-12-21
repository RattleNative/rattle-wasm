import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bindJson } from "../examples/json/binding.js";

const module = new WebAssembly.Module(readFileSync("build/json.wasm"));
const json = bindJson(module);

test("both JSON entry points share a single page and require no host calls", () => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.deepEqual(WebAssembly.Module.exports(module).map(e => e.name), [
    "memory", "__input_base", "akashi::body::valid_json", "akashi::batch::summarize",
  ]);
  assert.equal(json.capacity, 32728);
  assert.equal(new WebAssembly.Instance(module).exports.memory.buffer.byteLength, 65536);
});

test("Wasm validation and line summaries agree with native Akashi on arbitrary bytes", () => {
  const corpus = [
    "", "true", "false", "null", "01", "-0", "1e-3", "1e+", "true false", "[1,]", '"\\x00"',
    '"\\ud800"', '"\\udc00"', '"\\ud83d\\ude00"', "\uFEFF{}", "{}", "[1]\r\n\n{}\n",
    "[]\ninvalid\nnull", '{"k":[true,42,null],"k":"雪😀"}', '{"a":1', " \t\n\r", "\n".repeat(32728),
    "[" + "1,".repeat(2047) + "1]", '"' + "a".repeat(32726) + '"',
  ];
  for (const n of [1, 63, 64, 65, 256]) corpus.push("[".repeat(n) + "]".repeat(n));
  for (let n = 0; n < 256; ++n) {
    const prefix = Buffer.from('"' + "x".repeat(n));
    for (const tail of [[n], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80],
      [0xe2, 0x82], [0xf0, 0x90, 0x80, 0x80], Buffer.from("雪😀")]) {
      corpus.push(Buffer.concat([prefix, Buffer.from(tail), Buffer.from('"' + " ".repeat(160))]));
    }
  }
  for (const value of [null, false, -10.25, ["\\", '"', "\n", "雪"], { a: 42, b: {}, c: [] }]) {
    const bytes = Buffer.from(JSON.stringify(value));
    for (let i = 0; i <= bytes.length; i++) {
      corpus.push(bytes.subarray(0, i));
      for (const byte of [0, 9, 10, 34, 44, 92, 125, 255]) {
        const edited = Buffer.from(bytes);
        edited[i] = byte;
        corpus.push(edited);
      }
    }
  }
  const inputs = corpus.map(value => Buffer.from(value));
  const input = Buffer.concat(inputs.flatMap(bytes => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(bytes.length);
    return [size, bytes];
  }));
  const native = execFileSync("build/native/oracle", ["json"], { input, encoding: "utf8" }).trim().split("\n");
  assert.equal(native.length, inputs.length);
  for (const [i, bytes] of inputs.entries()) {
    const [document, records, valid, firstInvalid] = native[i].split(" ");
    assert.equal(json.valid(bytes), document === "true", "document " + i);
    assert.deepEqual(json.summarize(bytes), {
      records: Number(records), valid: Number(valid), firstInvalid: Number(firstInvalid),
    }, "batch " + i);
  }
});

test("batch framing counts blank lines, accepts CRLF, and never adds a trailing record", () => {
  for (const [text, records, valid, firstInvalid] of [
    ["", 0, 0, 0], ["\n", 1, 0, 1], ["1\n", 1, 1, 0], ["1\r\n2", 2, 2, 0],
    ['"a\\nb"\n{}\n', 2, 2, 0], ["{}\n\n01\n3", 4, 2, 2], ["[]\n0\n?", 3, 2, 3],
    ["0\n".repeat(16364), 16364, 16364, 0],
  ]) {
    assert.deepEqual(json.summarize(Buffer.from(text)), { records, valid, firstInvalid });
    assert.equal(json.valid(Buffer.from("false")), true);
  }
  assert.throws(() => json.valid(new Uint8Array(32729)), RangeError);
  assert.equal(json.valid(Buffer.from("null")), true);
});

test("line masks handle every block offset, adjacent delimiters, and scalar tails", () => {
  for (let prefix = 0; prefix < 96; prefix++) {
    for (let suffix = 0; suffix < 32; suffix++) {
      const input = " ".repeat(prefix) + "0\n\n{\nnull\ntrue" + " ".repeat(suffix);
      assert.deepEqual(json.summarize(Buffer.from(input)), { records: 5, valid: 3, firstInvalid: 2 });
    }
  }
});
