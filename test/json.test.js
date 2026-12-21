import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cases } from "../bench/json/cases.js";
import { js } from "../bench/json/validate.js";
import { bindBytes } from "../examples/bytes.js";
import { bindJson } from "../examples/json/binding.js";

const code = readFileSync("build/json.wasm");
const module = new WebAssembly.Module(code);
const json = bindJson(module);
const original = bindJson(new WebAssembly.Module(readFileSync("build/json-reference.wasm")));

test("benchmark controls agree on every fixture and document their policy differences", () => {
  assert.equal(js.capacity, json.capacity);
  for (const { label, path, body, expected, status } of cases) {
    const bytes = Buffer.from(body);
    for (const kernel of [js, original, json]) {
      if (path === "/batch") {
        assert.deepEqual(kernel.summarize(bytes), JSON.parse(expected), label);
        assert.equal(status, 200);
      } else {
        assert.equal(kernel.valid(bytes), expected === "valid", label);
        assert.equal(status, expected === "valid" ? 200 : 400);
      }
    }
  }
  for (const kernel of [js, original, json]) {
    const badUtf8 = Buffer.from([48, 10, 34, 255, 34, 10, 49]);
    assert.deepEqual(kernel.summarize(badUtf8), { records: 3, valid: 2, firstInvalid: 2 });
    assert.equal(kernel.valid(Buffer.from("\uFEFF{}")), false);
  }
  for (const value of ['"\\uD800"', "[".repeat(65) + "]".repeat(65)]) {
    assert.equal(js.valid(Buffer.from(value)), true);
    assert.equal(original.valid(Buffer.from(value)), false);
    assert.equal(json.valid(Buffer.from(value)), false);
  }
});

test("both JSON entry points share a single page and require no host calls", () => {
  assert.equal(code.includes(Buffer.from(process.cwd())), false);
  assert.equal(code.includes(Buffer.from("build/json.")), false);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.deepEqual(WebAssembly.Module.exports(module).map(e => e.name), [
    "memory", "__input_base", "akashi::batch::summarize", "akashi::scan::valid_json",
  ]);
  assert.equal(json.capacity, 32728);
  assert.equal(new WebAssembly.Instance(module).exports.memory.buffer.byteLength, 65536);
});

test("both memory profiles agree with native Akashi for documents and line summaries", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-json-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, "document.wasm");
  const root = join(process.env.AKASHI || "../hono", "src/lib.rt");
  execFileSync("tools/rt2wasm.sh", ["--memory", root, "akashi", output, "body::valid_json"]);
  const raw = bindBytes(new WebAssembly.Module(readFileSync(output)), "akashi::body::valid_json");
  assert.equal(raw.capacity, json.capacity + 32768);
  const unoptimized = join(dir, "scan.wasm");
  execFileSync("bash", ["tools/json.sh", "--unoptimized", unoptimized]);
  const scan = bindJson(new WebAssembly.Module(readFileSync(unoptimized)));
  assert.equal(scan.capacity, raw.capacity);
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
      if (i === bytes.length) continue;
      for (const byte of [0, 9, 10, 34, 44, 92, 125, 255]) {
        const edited = Buffer.from(bytes);
        edited[i] = byte;
        corpus.push(edited);
      }
    }
  }
  // Start each token in every SIMD lane, including signs and leading zeros
  // immediately before a block boundary. Also exercise the batch entry point.
  for (let i = 0; i < 32; i++) {
    const prefix = "[" + "8".repeat(32 + i) + ",";
    for (const token of [
      "0", "-0", "00", "-00", "1", "1.", ".2", "0.0", "-1e+02", "3E-000", "1e",
      "2e+", "1e1.1", "1.2.3", "1e2e3", "1e+-1", "1ee-3", "--0", "+1", "", "1,",
      "0" + "1".repeat(80), "3." + "1".repeat(70) + ".1", "1e-" + "0".repeat(90) + "e1",
      "1." + "0".repeat(96) + "e+08", "1e-" + "0".repeat(96) + ",-12.0e-3",
      " {},true,null", "[1,2]", '"雪"', " 10 ", "false", "02,null", "3.,[]",
    ]) {
      const value = prefix + token + "]";
      corpus.push(value, "true\n" + value + "\n[]\n");
    }
  }
  // Shift structural bytes, escaped quotes, and UTF-8 sequences through all
  // SIMD lanes. Include values that span several blocks and resume the
  // enclosing object immediately after a numeric leaf.
  const readings = Array.from({ length: 64 }, (_, k) => k - 32).join(", ");
  for (let i = 0; i < 32; i++) {
    const pad = " ".repeat(i);
    const key = "x".repeat(32 + i);
    for (const escape of [String.raw`\uD83D\uDE00`, String.raw`\uD800`, String.raw`\u0000`,
      String.raw`\udbff\udfff`, String.raw`\x11`, String.raw`\"`, String.raw`\\`, "\0", "\t", "雪"]) {
      corpus.push('{"' + key + escape + '": ["[,}:]",true,false,null,{"data":[' + readings + ']}]}');
    }
    for (const suffix of ["]", ",]", ",{}]", ", 1e-5 ]", ",null,[]]", ",\0]", "},[]]"]) {
      corpus.push(pad + '[{"d":[' + readings + '],"s":"}]}[,]:"}' + suffix);
    }
    for (const depth of [63, 64, 65]) {
      corpus.push(pad + "[".repeat(depth) + readings + "]".repeat(depth));
    }
    const binary = Buffer.from(pad + '{"items":[' + readings + '],"text":"' + key + '😀"}');
    corpus.push(Buffer.from(binary));
    binary[binary.length - 5] = 255;
    corpus.push(Buffer.from(binary));
  }
  const inputs = corpus.map(value => Buffer.from(value));
  t.diagnostic("Native comparison inputs: " + inputs.length);
  const input = Buffer.concat(inputs.flatMap(bytes => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(bytes.length);
    return [size, bytes];
  }));
  const native = execFileSync("build/native/oracle", ["json"], { input, encoding: "utf8" }).trim().split("\n");
  assert.equal(native.length, inputs.length);
  for (const [i, bytes] of inputs.entries()) {
    const [document, records, valid, firstInvalid] = native[i].split(" ");
    assert.equal(raw.run(bytes).result.getUint8(0) !== 0, document === "true", "unoptimized document " + i);
    assert.equal(json.valid(bytes), document === "true", "document " + i);
    assert.equal(scan.valid(bytes), document === "true", "unoptimized scan " + i);
    const summary = { records: Number(records), valid: Number(valid), firstInvalid: Number(firstInvalid) };
    assert.deepEqual(json.summarize(bytes), summary, "batch " + i);
    assert.deepEqual(scan.summarize(bytes), summary, "unoptimized batch " + i);
  }
});

test("numeric masks match the original grammar for every byte and tail alignment", () => {
  const compare = bytes => {
    const expected = original.valid(bytes);
    assert.equal(json.valid(bytes), expected, bytes.toString("hex"));
  };
  for (let i = 0; i < 32; i++) {
    const prefix = "[" + "7".repeat(31 + i) + ",";
    const input = Buffer.from(prefix + "-0.125E-02,10,1234567890123456789012345678901234567890]");
    for (let offset = prefix.length - 1; offset < prefix.length + 11; offset++) {
      const saved = input[offset];
      for (let byte = 0; byte < 256; byte++) {
        input[offset] = byte;
        compare(input);
      }
      input[offset] = saved;
    }
    for (const size of [31, 32, 33, 63, 64, 65, 32726]) {
      const bytes = Buffer.from("[" + "1".repeat(size) + "]");
      compare(bytes);
      bytes[1 + i % size] = 44;
      compare(bytes);
    }
  }
});

test("whitespace across block boundaries separates values but never splits a number", () => {
  for (let i = 0; i < 32; ++i) {
    const first = "9".repeat(32 + i);
    for (const ws of [" ", "\t", "\r", "\n", " \t\n\r".repeat(24)]) {
      for (const [token, valid] of [
        [ws + "-0.05E-07" + ws, true], ["0" + ws + ", " + ws + "4", true],
        ["1" + ws + "2", false], ["1" + ws + ".2", false], ["1" + ws + "e3", false],
        ["1." + ws + "0", false], ["1e" + ws + "+2", false], ["1e+" + ws + "2", false],
        ["-" + ws + "3", false], [ws + "03", false], [ws, false],
      ]) {
        const bytes = Buffer.from("[" + first + ws + "," + token + "]");
        assert.equal(original.valid(bytes), valid);
        assert.equal(json.valid(bytes), valid, bytes.toString());
      }
      assert.equal(json.valid(Buffer.from("[" + ws.repeat(32 + i) + "]")), true);
    }
  }
});

test("all five-character numeric fragments agree across SIMD boundaries", () => {
  // A representative of each numeric token class, with zero separate from
  // other digits. Place the same fragments across the first and second blocks.
  const alphabet = "01+-.e,";
  for (const width of [28, 62]) {
    const prefix = "[" + "7".repeat(width) + ",";
    const bytes = Buffer.from(prefix + "00000,3]");
    for (let code = 0; code < alphabet.length ** 5; code++) {
      let remaining = code;
      for (let j = 0; j < 5; ++j) {
        bytes[prefix.length + j] = alphabet.charCodeAt(remaining % alphabet.length);
        remaining = Math.floor(remaining / alphabet.length);
      }
      assert.equal(json.valid(bytes), original.valid(bytes), bytes.toString());
    }
  }
});

test("short ASCII string shortcut falls back on quotes, escapes, controls, and UTF-8", () => {
  for (let n = 0; n <= 32; n++) {
    for (const tail of ["", '"', "\n", "\0", '\\"', "\\uD800", "\\uDC00", "雪", "😀", "\\"]) {
      const bytes = Buffer.from('"' + "x".repeat(n) + tail + '"');
      assert.equal(json.valid(bytes), original.valid(bytes), bytes.toString("hex"));
    }
    const invalid = Buffer.concat([Buffer.from('"' + "x".repeat(n)), Buffer.from([255, 34])]);
    assert.equal(json.valid(invalid), false);
  }
});

test("string scans check the full interior, escapes, and UTF-8", () => {
  for (let i = 0; i < 64; i++) {
    const prefix = '"' + "a".repeat(i);
    const suffix = "x".repeat(32) + '"';
    for (const sample of ['\\"', '"', "\\n", "\\x", "\\uD800", "\\uD800\\uDC00", "😀", "\0", "\n"]) {
      const bytes = Buffer.from(prefix + sample + suffix);
      assert.equal(json.valid(bytes), original.valid(bytes));
    }
    const bytes = Buffer.from(prefix + "x" + suffix);
    for (let byte = 0; byte < 256; byte++) {
      bytes[bytes.length - 2] = byte;
      assert.equal(json.valid(bytes), original.valid(bytes), bytes.toString("hex"));
    }
  }
});

test("structural indexes agree with Akashi after edits to nested and escaped documents", () => {
  const values = [
    { items: [[3, -12, 0.02, 1e30], { nested: [true, false, null, [1]] }], end: 1 },
    { text: 'x".,[]{}\\'.repeat(6) + "\t\n雪", ok: true },
    [Array.from({ length: 32 }, (_, i) => i), "😀", [], {}, {}],
  ];
  for (const value of values) {
    for (const indent of [0, 2]) {
      const bytes = Buffer.from(JSON.stringify(value, null, indent));
      for (let i = 0; i < bytes.length; i++) {
        const saved = bytes[i];
        for (const b of [0, 9, 10, 13, 31, 32, 34, 44, 48, 58, 91, 92, 93, 123, 125, 128, 255]) {
          bytes[i] = b;
          assert.equal(json.valid(bytes), original.valid(bytes), bytes.toString("hex"));
        }
        bytes[i] = saved;
        const shortened = bytes.subarray(0, i);
        assert.equal(json.valid(shortened), original.valid(shortened));
      }
    }
  }
});

test("seeded mixed documents and 100,000 single-byte edits match Akashi", () => {
  // xorshift32 keeps failures reproducible across runs and Node versions.
  let seed = 26531;
  const random = limit => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % limit;
  };
  const pick = values => values[random(values.length)];
  const whitespace = () => pick(["", "\t", " ", "\r\n", " ".repeat(random(50))]);
  const number = () => pick(["0", "-0", "-1.25e-00024", "0.0E+003", "123456", String(random(123456))]);
  function generate(depth) {
    if (!depth || !random(4)) {
      const digits = number();
      const text = pick(['[true]\n"', "a".repeat(random(80)), '],"{\\', "雪☃🌲", "\0"]);
      return pick(["true", "false", "null", digits, JSON.stringify(text)]);
    }
    const kind = random(3);
    const parts = Array.from({ length: random(kind === 0 ? 30 : 4) }, () => {
      if (kind === 0) return number();
      const key = kind === 2 ? '"test"' + whitespace() + ":" + whitespace() : "";
      return key + generate(depth - 1);
    });
    const inner = whitespace() + parts.join(whitespace() + "," + whitespace()) + whitespace();
    return kind === 2 ? "{" + inner + "}" : "[" + inner + "]";
  }
  const symbols = Buffer.from('\r \t\n,+-.e[]{}012":\\');
  for (let i = 0; i < 10000; i++) {
    const bytes = Buffer.from(whitespace() + generate(4) + whitespace());
    assert.equal(original.valid(bytes), true);
    assert.equal(json.valid(bytes), true);
    for (let j = 0; j < 10; j++) {
      const at = random(bytes.length);
      const saved = bytes[at];
      bytes[at] = random(2) ? random(256) : pick(symbols);
      assert.equal(json.valid(bytes), original.valid(bytes), "document " + i + ", edit " + j);
      bytes[at] = saved;
    }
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
  for (let prefix = 0; prefix < 128; prefix++) {
    for (let suffix = 0; suffix < 64; suffix++) {
      const input = " ".repeat(prefix) + "0\n\n{\nnull\ntrue" + " ".repeat(suffix);
      assert.deepEqual(json.summarize(Buffer.from(input)), { records: 5, valid: 3, firstInvalid: 2 });
    }
  }
});

test("JSON Fetch policy checks method, resource, size, and both reply shapes", async () => {
  const { createWorker } = await import("../examples/json/fetch.js");
  const worker = createWorker(json);
  const post = (path, body) => worker.fetch(new Request("https://example.org" + path, { method: "POST", body }));
  assert.equal((await post("/missing", "")).status, 404);
  const denied = await worker.fetch(new Request("https://example.org/batch"));
  assert.equal(denied.status, 405);
  assert.equal(denied.headers.get("Allow"), "POST");
  assert.equal((await post("/valid-json", " ".repeat(32729))).status, 413);
  assert.equal(await (await post("/valid-json", "true")).text(), "valid");
  assert.equal((await post("/valid-json", "1e")).status, 400);
  assert.deepEqual(await (await post("/batch?x=1", "0\n")).json(), { records: 1, valid: 1, firstInvalid: 0 });
});

test("workerd handles fragmented JSON Lines, malformed bytes, and concurrent requests", async t => {
  const { createTestHarness } = await import("wrangler");
  const server = createTestHarness({ workers: [{ configPath: "./examples/json/wrangler.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const post = (path, body) => fetch(new URL(path, url), { method: "POST", body, duplex: "half" });
  const stream = new ReadableStream({
    start(controller) {
      for (const b of Buffer.from('"雪"\r\n01\n[]')) controller.enqueue(Uint8Array.of(b));
      controller.close();
    },
  });
  assert.deepEqual(await (await post("/batch", stream)).json(), { records: 3, valid: 2, firstInvalid: 2 });
  for (const [body, status] of [
    [Buffer.from([34, 255, 34]), 400], ["", 400], ['"\\ud800"', 400], ['"\\ud83d\\ude00"', 200],
    ["[".repeat(64) + "]".repeat(64), 200], ["[".repeat(65) + "]".repeat(65), 400],
    ['"' + "x".repeat(32726) + '"', 200], ["0".repeat(32729), 413],
  ]) {
    const reply = await post("/valid-json", body);
    assert.equal(reply.status, status);
    assert.equal(await reply.text(), status === 200 ? "valid" : status === 400 ? "invalid" : "");
  }
  const values = "[" + "-2.5E-03,".repeat(2048) + "1";
  assert.equal((await post("/valid-json", values + "]")).status, 200);
  assert.equal((await post("/valid-json", values + ",]")).status, 400);
  const line = "[" + "2,".repeat(32) + "0";
  assert.deepEqual(await (await post("/batch", line + "]\n" + line + "0]")).json(),
    { records: 2, valid: 1, firstInvalid: 2 });
  await Promise.all(Array.from({ length: 32 }, async (_, n) => {
    const batch = await post("/batch", "true\n".repeat(n) + "?\n");
    assert.deepEqual(await batch.json(), { records: n + 1, valid: n, firstInvalid: n + 1 });
    assert.equal(await (await post("/valid-json", JSON.stringify({ n }))).text(), "valid");
  }));
});
