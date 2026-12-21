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
  ["grayscale", "convert", "--compact", 1],
]) {
  test(`${name} produces the same bytes and result in both memory profiles`, t => {
    const dir = mkdtempSync(join(tmpdir(), "rattle-profiles-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const output = join(dir, name + ".wasm");
    execFileSync("tools/rt2wasm.sh", [other, `examples/${name}/src/lib.rt`, name, output, symbol]);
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
