import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const source = "examples/status/src/lib.rt";
const status = readFileSync("build/status.wasm");

test("direct MIR output has only the requested export and no memory or imports", () => {
  const mod = new WebAssembly.Module(status);
  assert.deepEqual(WebAssembly.Module.imports(mod), []);
  assert.deepEqual(WebAssembly.Module.exports(mod), [{ name: "status::classify", kind: "function" }]);
  const classify = new WebAssembly.Instance(mod).exports["status::classify"];
  for (let n = 0; n <= 65535; n++) {
    const expected = n >= 500 ? 2 : Number(n >= 200 && n < 300);
    assert.equal(classify(n), expected);
  }
  assert.equal(classify(65536 + 200), 1);
});

test("a relocated SDK builds without sibling checkouts or node_modules", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-wasm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sdk = join(dir, "tools");
  cpSync(resolve(process.env.RATTLE_WASM_SDK ?? "build/sdk"), sdk, { recursive: true });
  cpSync(source, join(dir, "lib.rt"));
  const exe = join(sdk, "rattle-wasm");
  const options = { cwd: dir, env: { PATH: process.env.PATH } };
  execFileSync(exe, ["lib.rt", "status", "out.wasm", "classify"], options);
  const output = join(dir, "out.wasm");
  assert.deepEqual(readFileSync(output), status);
  execFileSync(exe, ["--memory", "lib.rt", "status", "memory.wasm", "classify", "is_success"], options);
  const mod = new WebAssembly.Module(readFileSync(join(dir, "memory.wasm")));
  assert.deepEqual(WebAssembly.Module.imports(mod), []);
  const api = new WebAssembly.Instance(mod).exports;
  const view = new DataView(api.memory.buffer);
  const classify = api["status::classify"];
  const input = 65536;
  const outputAddress = input + 8;
  assert.throws(() => classify(outputAddress, view.byteLength - 1), WebAssembly.RuntimeError);
  for (let n = 0; n <= 65535; n++) {
    view.setUint16(input, n, true);
    classify(outputAddress, input);
    assert.equal(view.getUint8(outputAddress), n >= 500 ? 2 : Number(n >= 200 && n < 300));
    api["status::is_success"](outputAddress, input);
    assert.equal(view.getUint8(outputAddress), Number(n >= 200 && n < 300));
  }
  const missing = spawnSync(exe, ["lib.rt", "status", "out.wasm", "absent"], options);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr.toString(), /missing function/);
  assert.deepEqual(readFileSync(output), status);
});
