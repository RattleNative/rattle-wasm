// Compare both backends in one V8 process with identical MIR, inputs, and JS.
// The scalar pagination module is an unchanged control for timing noise.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { bindEvents } from "../examples/events/binding.js";
import { bufferInputs, nestedInputs } from "./staging/stats.js";
import { bindBytes } from "../examples/bytes.js";
import { bindPagination } from "../examples/pagination/pagination.js";
import { bindRouter, createRouter } from "../examples/router/router.js";
import { routes } from "./lookup/large.js";

const plain = process.argv.includes("--without-binaryen");
const lowering = process.argv.includes("--lowering");
if (lowering && plain) throw new Error("The lowering comparison uses optimized Worker builds");
const baseline = lowering ? "lowering-baseline" : "baseline";
const output = lowering ? "build/lowering.json" : plain ? "build/backend-plain.json" : "build/backend.json";
if (plain) {
  // Assemble the same WAT without the final optimization pass. Leave the
  // Worker artifact intact for the HTTP comparison.
  execFileSync("node_modules/.bin/wat2wasm", ["build/router.wat", "-o", "build/router-plain.wasm"]);
}

const report = {
  cpu: cpus()[0].model,
  node: process.version,
  baseline: readFileSync(`build/${baseline}/revision`, "utf8").trim(),
  modules: {}, cases: [],
};

function load(name, folder) {
  const source = name === "words" && !folder ? baseline + "/control/" : folder;
  const file = `build/${source}${name}`;
  const unoptimized = plain && !folder && name === "router";
  const code = readFileSync(file + (unoptimized ? "-plain.wasm" : ".wasm"));
  const wat = readFileSync(file + ".wat", "utf8");
  const module = new WebAssembly.Module(code);
  const memory = new WebAssembly.Instance(module).exports.memory;
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  report.modules[name] ??= {};
  const details = {
    wasmBytes: code.length,
    linearBytes: memory?.buffer.byteLength ?? 0,
    copies: wat.match(/\(memory\.copy /g)?.length ?? 0,
  };
  report.modules[name][folder ? "before" : "after"] = details;
  if (lowering) {
    const disassembly = execFileSync("node_modules/.bin/wasm2wat", [file + ".wasm"],
      { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
    const ops = [...disassembly.matchAll(/^ +([\w.]+)/gm)].map(m => m[1]);
    const count = pattern => ops.filter(op => pattern.test(op)).length;
    details.addressChecksBeforeOptimization = wat.match(/\(call \$addr /g)?.length ?? 0;
    details.instructions = {
      calls: count(/^call$/), copies: count(/^memory\.copy$/),
      loads: count(/\.load/), stores: count(/\.store/), traps: count(/^unreachable$/),
    };
  }
  return module;
}

function pair(name) {
  return [load(name, baseline + "/"), load(name, "")];
}

function batch(fn, count) {
  let checksum = 0;
  const start = performance.now();
  for (let i = 0; i < count; i++) checksum += fn(i);
  return { ns: (performance.now() - start) * 1e6 / count, checksum };
}

function median(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const half = sorted.length / 2;
  return (sorted[half - 1] + sorted[half]) / 2;
}

function compare(label, count, variants, score) {
  for (let i = 0; i < Math.min(256, count); i++) assert.deepEqual(variants[0](i), variants[1](i));
  const run = variants.map(fn => i => score(fn(i)));
  for (const fn of run) batch(fn, Math.min(count, 10000));
  const samples = [[], []];
  for (let round = 0; round < 12; round++) {
    const first = round % 2;
    const a = batch(run[first], count);
    const b = batch(run[1 - first], count);
    assert.equal(a.checksum, b.checksum);
    samples[first].push(+a.ns.toFixed(2));
    samples[1 - first].push(+b.ns.toFixed(2));
  }
  const [before, after] = samples.map(median);
  const speedup = +(before / after).toFixed(2);
  console.log(label, { before, after, speedup });
  report.cases.push({ label, count, beforeNs: samples[0], afterNs: samples[1], speedup });
}

assert.deepEqual(readFileSync(`build/${baseline}/pagination.wasm`), readFileSync("build/pagination.wasm"));
compare("pagination", 500000, pair("pagination").map(module => {
  const page = bindPagination(module);
  return i => page(100000 + i, 1 + i % 200, 1 + i % 1000);
}), x => x.pages + x.offset + x.count);

for (const size of [64, 16384]) {
  const count = size === 64 ? 50000 : 256;
  const text = new TextEncoder().encode("one two\tthree\n".repeat(Math.ceil(size / 14))).slice(0, size);
  compare(`words ${size}`, count, pair("words").map(module => {
    const words = bindBytes(module, "words::count");
    return () => {
      const { result } = words.run(text);
      return [Number(result.getBigUint64(0, true)), Number(result.getBigUint64(8, true)),
        Number(result.getBigUint64(16, true))];
    };
  }), x => x[0] + x[1] + x[2]);
  const pixels = Uint8Array.from({ length: size }, (_, i) => (i * 73 + (i >> 3)) & 255);
  const grayscale = pair("grayscale");
  compare(`grayscale ${size}`, count, grayscale.map(module => {
    const gray = bindBytes(module, "grayscale::convert");
    return () => {
      const { result, bytes } = gray.run(pixels);
      if (!result.getUint8(0)) throw new Error("Incomplete pixel");
      return bytes.slice();
    };
  }), x => x[0] + x[size - 2]);
  if (lowering) {
    // Consume each result before the next call to isolate output allocation.
    compare(`grayscale borrowed ${size}`, count, grayscale.map(module => {
      const gray = bindBytes(module, "grayscale::convert");
      return () => {
        const { result, bytes } = gray.run(pixels);
        if (!result.getUint8(0)) throw new Error("Incomplete pixel");
        return bytes;
      };
    }), x => x[0] + x[size - 2]);
  }
}

const routers = pair("router");
const table = [
  ["/health", "exact", 0], ["/users", "param", 7], ["/assets", "wildcard", 8],
  ["/org", "segments", 9, ":user/items/:item"],
];
const small = routers.map(module => createRouter(module, table));

// Prepare the descriptors once to isolate the export call and a result read.
// The adapter checks the full result separately for every path below.
function prepared(module, path) {
  const api = new WebAssembly.Instance(module).exports;
  const result = api.__input_base?.value ?? 65536;
  const view = new DataView(api.memory.buffer);
  const lookup = api["akashi::router::lookup"];
  bindRouter(api, table)(path);
  return () => {
    lookup(result, result + 24, result + 40);
    return view.getUint32(result + 8, true);
  };
}

const hit = x => x ? x.id + x.capture.length : -1;
for (const path of ["/health", "/users/42", "/assets/css/app.css", "/org/a/items/42", "/missing"]) {
  compare(`prepared ${path}`, 50000, routers.map(module => prepared(module, path)), x => x);
  compare(path, 20000, small.map(match => () => match(path)), hit);
}
const entries = routes();
const paths = entries.map((_, i) => entries[(i * 73 + 19) % 256][0] + "/" + i);
for (const indexed of [false, true]) {
  compare(indexed ? "indexed 256" : "linear 256", indexed ? 32768 : 2048, routers.map(module => {
    const match = createRouter(module, entries, { indexed });
    return i => match(paths[i % 256]);
  }), hit);
}
if (lowering) {
  const schemas = pair("reports").map(module => bindEvents(module).schema("latency"));
  for (const { label, body, expected } of [...bufferInputs, nestedInputs[0]]) {
    const bytes = new TextEncoder().encode(body);
    for (const method of ["aggregate", "prefix"]) {
      const answer = JSON.parse(expected);
      if (method === "prefix") answer.consumed = bytes.length;
      const jobs = schemas.map(schema => {
        const run = schema[method];
        assert.deepEqual(run(bytes), answer);
        return () => run(bytes);
      });
      // Process 4 MiB per batch, including the small single-record case.
      compare(`${method} ${label}`, (4 << 20) / bytes.length, jobs,
        x => x.records + x.matched + x.count + x.sum + x.min + x.max + (x.consumed ?? 0));
    }
  }
}
writeFileSync(output, JSON.stringify(report, null, 2) + "\n");
