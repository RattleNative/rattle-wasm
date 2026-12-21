// Compare warmed JS and Wasm kernels with the same inputs and owned outputs.
// Exclude HTTP, JSON serialization, module initialization, and compilation.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindBytes } from "../examples/bytes.js";
import { bindPagination } from "../examples/pagination/pagination.js";

const report = { cpu: cpus()[0].model, node: process.version, modules: {}, cases: [] };

function load(name) {
  const code = readFileSync(`build/${name}.wasm`);
  const module = new WebAssembly.Module(code);
  const memory = new WebAssembly.Instance(module).exports.memory;
  report.modules[name] = { wasmBytes: code.length, linearBytes: memory?.buffer.byteLength ?? 0 };
  return module;
}

function batch(fn, count) {
  let sum = 0;
  const start = performance.now();
  for (let i = 0; i < count; i++) sum += fn(i);
  const elapsed = performance.now() - start;
  assert.ok(Number.isSafeInteger(sum));
  return elapsed * 1e6 / count;
}

function compare(name, bytes, js, wasm, score) {
  for (let i = 0; i < 32; i++) assert.deepEqual(wasm(i), js(i));
  const run = { js: i => score(js(i)), wasm: i => score(wasm(i)) };
  const counts = {};
  const samples = { js: [], wasm: [] };
  const warmup = bytes > 1024 ? 64 : 4096;
  for (const key of Object.keys(run)) {
    batch(run[key], warmup);
    const ns = batch(run[key], warmup);
    counts[key] = Math.max(16, Math.min(500000, Math.ceil(1e7 / ns)));
  }
  for (let round = 0; round < 8; round++) {
    for (const key of round % 2 ? ["js", "wasm"] : ["wasm", "js"]) {
      samples[key].push(Number(batch(run[key], counts[key]).toFixed(2)));
    }
  }
  function median(values) {
    const sorted = [...values].sort((a, b) => a - b);
    return Number(((sorted[3] + sorted[4]) / 2).toFixed(2));
  }
  const medianNs = { js: median(samples.js), wasm: median(samples.wasm) };
  console.log(name, bytes, medianNs);
  report.cases.push({ name, bytes, counts, samples, medianNs });
}

const page = bindPagination(load("pagination"));
compare("pagination", 0, i => {
  const total = 100000 + i;
  const size = 1 + (i % 200);
  const offset = Math.min(total, (i % 1000) * size);
  return { pages: Math.ceil(total / size), offset, count: Math.min(size, total - offset) };
}, i => page(100000 + i, 1 + (i % 200), 1 + (i % 1000)),
({ pages, offset, count }) => pages + offset + count);

const words = bindBytes(load("words"), "words::count");
const gray = bindBytes(load("grayscale"), "grayscale::convert");
for (const length of [64, 16384]) {
  const text = new TextEncoder().encode("one two\tthree\n".repeat(Math.ceil(length / 14))).slice(0, length);
  compare("words", length, () => {
    let lines = 0;
    let count = 0;
    let inside = false;
    for (const byte of text) {
      if (byte === 10) lines++;
      const next = byte !== 32 && (byte < 9 || byte > 13);
      if (next && !inside) count++;
      inside = next;
    }
    return { lines, words: count, bytes: text.length };
  }, () => {
    const { result } = words.run(text);
    return {
      lines: Number(result.getBigUint64(0, true)),
      words: Number(result.getBigUint64(8, true)),
      bytes: Number(result.getBigUint64(16, true)),
    };
  }, stats => stats.lines + stats.words + stats.bytes);

  const pixels = Uint8Array.from({ length }, (_, i) => (i * 73 + (i >> 3)) & 255);
  compare("grayscale", length, () => {
    const out = pixels.slice();
    for (let i = 0; i < length; i += 4) {
      const y = (77 * out[i] + 150 * out[i + 1] + 29 * out[i + 2] + 128) >> 8;
      out[i] = out[i + 1] = out[i + 2] = y;
    }
    return out;
  }, () => {
    const { result, bytes } = gray.run(pixels);
    if (!result.getUint8(0)) throw new Error("Unexpected partial pixel");
    return bytes.slice();
  }, bytes => bytes[0] + bytes[length - 2]);
}
writeFileSync("build/examples.json", JSON.stringify(report, null, 2) + "\n");
