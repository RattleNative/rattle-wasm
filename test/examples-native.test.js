import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { bindBytes } from "../examples/bytes.js";
import { rgbaWorker } from "../examples/rgba/stream.js";
import { bindPagination } from "../examples/pagination/pagination.js";

function load(name) {
  const module = new WebAssembly.Module(readFileSync(`build/${name}.wasm`));
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  return module;
}

function native(name, input, args = []) {
  return execFileSync("build/native-examples/oracle", [name, ...args.map(String)], { input });
}

function numbers(bytes) {
  return bytes.toString().trim().split(" ").map(Number);
}

test("pagination agrees with native Rattle and exact integer arithmetic at u32 boundaries", () => {
  const module = load("pagination");
  assert.ok(WebAssembly.Module.exports(module).every(e => e.kind === "function"));
  const paginate = bindPagination(module);
  for (const total of [0, 1, 100, 0x80000000, 0xffffffff]) {
    for (const size of [0, 1, 3, 100, 0xffffffff]) {
      for (const page of [0, 1, 2, 0x80000000, 0xffffffff]) {
        const result = paginate(total, size, page);
        const pages = size ? Math.ceil(total / size) : 0;
        const offset = !page || page > pages ? total : (page - 1) * size;
        assert.deepEqual(result, { pages, offset, count: Math.min(size, total - offset) });
        assert.deepEqual(Object.values(result), numbers(native("pagination", null, [total, size, page])));
      }
    }
  }
});

test("word counts match native Rattle over empty, multibyte, binary, and full inputs", () => {
  const words = bindBytes(load("words"), "words::count");
  assert.equal(words.capacity, 32768 - 40);
  const all = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (const input of [
    Buffer.alloc(0), Buffer.from("a\tb\nc\vd\fe\rf g"), Buffer.from("雪 😀\r\nabc"),
    all, Buffer.alloc(words.capacity, 10), Buffer.alloc(words.capacity, 65),
  ]) {
    const { bytes, result } = words.run(input);
    assert.deepEqual([...bytes], [...input]);
    const stats = [0, 8, 16].map(offset => Number(result.getBigUint64(offset, true)));
    assert.deepEqual(stats, numbers(native("words", input)));
  }
  assert.throws(() => words.run("text"), TypeError);
  assert.throws(() => words.run(new Uint8Array(words.capacity + 1)), RangeError);
});

test("RGBA writes agree with native Rattle and leave malformed inputs untouched", () => {
  const gray = bindBytes(load("grayscale"), "grayscale::convert");
  assert.equal(gray.capacity, 65536 - 40);
  for (const n of [0, 1, 2, 3, 4, 7, 8, 255, 256, 1024, gray.capacity]) {
    const input = Uint8Array.from({ length: n }, (_, i) => (i * 73 + (i >> 3)) & 255);
    const expected = native("grayscale", input);
    const { result, bytes } = gray.run(input);
    assert.equal(result.getUint8(0), Number(n % 4 === 0));
    assert.equal(result.getUint8(0), expected[0]);
    assert.deepEqual(Buffer.from(bytes), expected.subarray(1));
    if (n % 4) assert.deepEqual(bytes, input);
    else for (let i = 0; i < n; i += 4) {
      const y = (77 * input[i] + 150 * input[i + 1] + 29 * input[i + 2] + 128) >> 8;
      assert.equal(bytes[i], y);
      assert.equal(bytes[i + 1], y);
      assert.equal(bytes[i + 2], y);
      assert.equal(bytes[i + 3], input[i + 3]);
    }
  }
});

test("streamed RGBA totals agree with one native pass through the entire upload", async () => {
  const app = rgbaWorker(load("rgba"));
  for (const n of [0, 4, 32724, 32728, 32732, 65536, 1048576]) {
    const body = Uint8Array.from({ length: n }, (_, i) => (i * 73 + (i >> 3)) & 255);
    const expected = numbers(native("rgba", body));
    const reply = await app.fetch(new Request("https://test/", { method: "POST", body }));
    const { pixels, opaque, luma } = await reply.json();
    assert.deepEqual([pixels, opaque, luma], expected);
  }
});
