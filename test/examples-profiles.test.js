import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bindBytes } from "../examples/bytes.js";

function kernel(file, name) {
  const module = new WebAssembly.Module(readFileSync(file));
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  return bindBytes(module, name);
}

for (const [name, symbol, other, size] of [
  ["words", "count", "--memory", 24],
  ["rgba", "summary", "--memory", 24],
  ["grayscale", "convert", "--compact", 1],
]) {
  test(`${name} produces the same bytes and result in both memory profiles`, t => {
    const dir = mkdtempSync(join(tmpdir(), "rattle-profiles-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const output = join(dir, name + ".wasm");
    const source = name === "rgba" ? "grayscale" : name;
    execFileSync("tools/rt2wasm.sh", [other, `examples/${source}/src/lib.rt`, name, output, symbol]);
    const entry = name + "::" + symbol;
    const normal = kernel(`build/${name}.wasm`, entry);
    const alternate = kernel(output, entry);
    assert.equal(Math.abs(normal.capacity - alternate.capacity), 32768);
    for (const length of [0, 1, 4, 15, 16, 17, 255, 256, 257, 4096, 32728]) {
      const input = Uint8Array.from({ length }, (_, i) => (i * 113 + 41) & 255);
      const a = normal.run(input);
      const b = alternate.run(input);
      const fields = view => new Uint8Array(view.buffer, view.byteOffset, size);
      assert.deepEqual(fields(a.result), fields(b.result));
      assert.deepEqual(a.bytes, b.bytes);
    }
  });
}

test("byte kernels reuse equal-length views without carrying over input or length", () => {
  const words = kernel("build/words.wasm", "words::count");
  const first = words.run(Uint8Array.of(1, 2, 3));
  const next = words.run(Uint8Array.of(4, 5, 6));
  assert.equal(first.bytes, next.bytes);
  assert.deepEqual([...next.bytes], [4, 5, 6]);
  assert.throws(() => words.run(new Uint8Array(words.capacity + 1)), RangeError);
  for (const size of [3, 0, 0, words.capacity, 1, 0]) {
    const { bytes, result } = words.run(new Uint8Array(size));
    assert.equal(bytes.length, size);
    assert.equal(result.getBigUint64(16, true), BigInt(size));
  }
});

test("word starts and LF counts agree with scalar bytes at SIMD and tail boundaries", () => {
  const words = kernel("build/words.wasm", "words::count");
  function check(input) {
    let lines = 0;
    let count = 0;
    let inside = false;
    for (const b of input) {
      if (b === 10) lines++;
      const next = b !== 32 && (b < 9 || b > 13);
      if (next && !inside) count++;
      inside = next;
    }
    const { result } = words.run(input);
    assert.deepEqual([0, 8, 16].map(i => Number(result.getBigUint64(i, true))),
      [lines, count, input.length]);
  }
  for (const fill of [10, 65]) {
    for (let i = 0; i < 144; i++) {
      const input = new Uint8Array(145).fill(fill);
      for (const b of [0, 8, 9, 10, 11, 12, 13, 14, 31, 32, 33, 128, 255]) {
        input[i] = b;
        check(input);
      }
    }
  }
  for (let size = 0; size < 320; size++) {
    check(Uint8Array.from({ length: size }, (_, i) => (i * 113 + size) & 255));
  }
});
