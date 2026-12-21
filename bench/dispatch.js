// Node/V8 microbenchmark. Keep the input in Wasm memory between calls.
// Includes Akashi dispatch and output serialization, excludes HTTP and JS copies.
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

const load = name => new WebAssembly.Module(readFileSync(`build/${name}.wasm`));
const rattle = new WebAssembly.Instance(load("grammar")).exports;
const variants = { mixed: load("akashi"), rust: load("rust"), linked: load("linked") };
assert.equal(WebAssembly.Module.imports(variants.linked).length, 0);
assert.equal(WebAssembly.Module.imports(variants.rust).length, 0);
assert.equal(WebAssembly.Module.imports(variants.mixed).length, 4);
const cases = [
  [0, "/health", "", "ok"],
  [0, "/api/42", "", '{"id":"42"}'],
  [1, "/size", "a".repeat(1024), "1024"],
  [1, "/valid-json", "[" + "1,".repeat(2047) + "1]", "valid"],
];
const report = { node: process.version, variants: {} };

function prepare(app, [method, path, body, expected]) {
  const bytes = Buffer.from(path + body);
  const ptr = app.prepare(bytes.length);
  new Uint8Array(app.memory.buffer, ptr, bytes.length).set(bytes);
  const call = () => app.dispatch(method, path.length, 0, 0);
  const offset = call();
  const output = new DataView(app.memory.buffer, offset);
  assert.equal(output.getUint32(0, true), 200);
  const data = Buffer.from(app.memory.buffer, offset + 12 + output.getUint32(4, true), output.getUint32(8, true));
  assert.equal(data.toString(), expected);
  return call;
}

for (const [name, mod] of Object.entries(variants)) {
  const app = new WebAssembly.Instance(mod, { rattle }).exports;
  const pages = () => app.memory.buffer.byteLength / 65536;
  const stats = report.variants[name] = { initialPages: pages(), dispatch_us: {} };
  for (const c of cases) {
    const call = prepare(app, c);
    const rounds = [];
    const count = c[1] === "/valid-json" ? 4000 : 100000;
    for (let i = 0; i < 5000; i++) call();
    for (let r = 0; r < 5; r++) {
      const start = performance.now();
      for (let i = 0; i < count; i++) call();
      rounds.push(Number(((performance.now() - start) * 1000 / count).toFixed(3)));
    }
    stats.dispatch_us[c[1]] = rounds;
  }
  stats.afterCasesPages = pages();
  const maxBody = prepare(app, [1, "/size", "a".repeat(65536), "65536"]);
  stats.after64KiBPages = pages();
  for (let i = 0; i < 10000; i++) maxBody();
  stats.afterRepeatPages = pages();
}
console.dir(report, { depth: null });
writeFileSync("build/dispatch.json", JSON.stringify(report, null, 2) + "\n");
