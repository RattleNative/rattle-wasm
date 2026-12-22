import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { summarize, summarizePacked } from "../bench/bytes/rgba.js";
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

test("RGBA vector and scalar tails agree at the end of memory for every byte alignment", () => {
  const module = new WebAssembly.Module(readFileSync("build/rgba.wasm"));
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base.value;
  const view = new DataView(api.memory.buffer, base);
  for (let length = 0; length <= 80; length++) {
    const start = api.memory.buffer.byteLength - length;
    const data = new Uint8Array(api.memory.buffer, start);
    for (let i = 0; i < length; i++) data[i] = (i * 31 + length) & 255;
    for (let mask = 0; mask < 16; mask++) {
      let luma = 0;
      let opaque = 0;
      for (let i = 0; i + 4 <= length; i += 4) {
        data[i + 3] = mask & (1 << ((i / 4) % 4)) ? 255 : 254;
        if (data[i + 3] === 255) opaque++;
        luma += (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2] + 128) >> 8;
      }
      const before = data.slice();
      view.setBigUint64(24, BigInt(start), true);
      view.setBigUint64(32, BigInt(length), true);
      api["rgba::summary"](base, base + 24);
      assert.deepEqual([0, 8, 16].map(i => Number(view.getBigUint64(i, true))), [length >> 2, opaque, luma]);
      assert.deepEqual(data, before);
    }
  }
});

test("RGBA block totals agree with scalar rounding across all 24-bit colors", () => {
  const rgba = kernel("build/rgba.wasm", "rgba::summary");
  const block = new Uint8Array(4096 * 4);
  for (let start = 0; start < 1 << 24; start += block.length / 4) {
    let sum = 0;
    for (let i = 0; i < block.length; i += 4) {
      const color = start + i / 4;
      block[i] = color;
      block[i + 1] = color >> 8;
      block[i + 2] = color >> 16;
      sum += (77 * block[i] + 150 * block[i + 1] + 29 * block[i + 2] + 128) >> 8;
    }
    const { result } = rgba.run(block);
    assert.equal(result.getBigUint64(16, true), BigInt(sum));
    assert.equal(result.getBigUint64(8, true), 0n);
  }
});

test("packed JS matches the scalar RGBA control for unaligned views and every alpha", () => {
  const bytes = new Uint8Array(256 * 4 + 4);
  for (let offset = 0; offset < 4; offset++) {
    const input = bytes.subarray(offset, offset + 1024);
    for (let i = 0; i < 256; i++) input.set([255 - i, i * 73, i * 41, i], i * 4);
    assert.deepEqual(summarizePacked(input), summarize(input));
    assert.deepEqual(summarizePacked(input.subarray(0, 0)), summarize(input.subarray(0, 0)));
  }
});
