import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  execFileSync(exe, ["--optimize", "--compact", "lib.rt", "status", "opt.wasm", "classify"], options);
  const opt = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(join(dir, "opt.wasm")))).exports;
  const data = new DataView(opt.memory.buffer);
  const startAt = opt.__input_base.value;
  for (let i = 0; i <= 65535; i++) {
    data.setUint16(startAt, i, true);
    opt["status::classify"](startAt + 8, startAt);
    assert.equal(data.getUint8(startAt + 8), i >= 500 ? 2 : Number(i >= 200 && i < 300));
  }
  const core = join(sdk, "core.mir");
  const bytes = readFileSync(core);
  const start = bytes.indexOf(32) + 1;
  bytes[start] = bytes[start] === 48 ? 49 : 48;
  writeFileSync(core, bytes);
  const mismatch = spawnSync(exe, ["--memory", "lib.rt", "status", "out.wasm", "classify"], options);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr.toString(), /MIR compiler version mismatch/);
  assert.deepEqual(readFileSync(output), status);
  const missing = spawnSync(exe, ["lib.rt", "status", "out.wasm", "absent"], options);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr.toString(), /missing function/);
  assert.deepEqual(readFileSync(output), status);
});

test("the memory ABI walks a slice and checks pointer narrowing", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-slice-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [[], ["--optimize"]]) {
    const out = join(dir, "slice.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "--memory", "test/slice.rt", "sample", out, "segment"]);
    checkSegment(new WebAssembly.Module(readFileSync(out)));
  }
});

function checkSegment(mod) {
  const api = new WebAssembly.Instance(mod).exports;
  const segment = api["sample::segment"];
  const view = new DataView(api.memory.buffer);
  const end = view.byteLength;
  view.setBigUint64(65536, (1n << 32n) + 65568n, true);
  view.setBigUint64(65544, 1n, true);
  assert.throws(() => segment(65552, 65536), WebAssembly.RuntimeError);
  for (const size of [0, 1, 15, 16, 17, 255, 256, 257]) {
    view.setBigUint64(65536, BigInt(end - size), true);
    view.setBigUint64(65544, BigInt(size), true);
    const input = new Uint8Array(view.buffer, end - size, size);
    input.fill(65);
    segment(65552, 65536);
    assert.equal(view.getUint8(65552), 1);
    for (let i = 0; i < size; i++) {
      input[i] = 47;
      segment(65552, 65536);
      assert.equal(view.getUint8(65552), 0);
      input[i] = 65;
    }
  }
}

test("indexed loads and stores narrow once and still trap on invalid addresses", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-addresses-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [[], ["--optimize"]]) {
    const out = join(dir, "pointers.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "--compact", "test/slice.rt", "sample", out,
      "read_at", "write_at", "selected"]);
    const wat = readFileSync(join(dir, "pointers.wat"), "utf8");
    assert.match(wat, /\(i64\.load8_u \(i32\.wrap_i64 \(local\.get/);
    assert.match(wat, /\(i64\.store8 \(i32\.wrap_i64 \(local\.get/);
    assert.equal((wat.match(/\(call \$addr \(i64\.add/g) ?? []).length, 3);
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(out))).exports;
    const view = new DataView(api.memory.buffer);
    const base = api.__input_base.value;
    const target = view.byteLength - 1;
    const put = (offset, value) => view.setBigUint64(base + offset, BigInt(value), true);
    const read = () => api["sample::read_at"](base + 48, base, base + 32);
    const write = () => api["sample::write_at"](base + 48, base, base + 32, base + 40);
    const select = () => api["sample::selected"](base + 48, base, base + 16, base + 32, base + 41);
    put(0, target - 1);
    put(8, 2);
    put(16, 2 ** 32 + target - 1);
    put(24, 2);
    put(32, 1);
    view.setUint8(base + 40, 173);
    write();
    read();
    assert.equal(view.getUint8(base + 48), 173);
    view.setUint8(base + 41, 1);
    assert.throws(select, WebAssembly.RuntimeError);
    view.setUint8(base + 41, 0);
    select();
    assert.equal(view.getUint8(base + 48), 173);
    view.setUint8(base + 40, 99);
    for (const [pointer, length, index] of [
      [target, 1, 1], [target, 2, 1], [2 ** 32 + target, 1, 0],
      [2 ** 32 - 1, target + 2, target + 1],
    ]) {
      put(0, pointer);
      put(8, length);
      put(32, index);
      assert.throws(read, WebAssembly.RuntimeError);
      assert.throws(write, WebAssembly.RuntimeError);
      assert.equal(view.getUint8(target), 173);
    }
  }
});

test("slice equality handles short and block comparisons at the end of memory", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-equal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "equal.wasm");
  execFileSync("tools/rt2wasm.sh", ["--memory", "test/slice.rt", "sample", out, "equal"]);
  const mod = new WebAssembly.Module(readFileSync(out));
  const api = new WebAssembly.Instance(mod).exports;
  const view = new DataView(api.memory.buffer);
  const equal = () => {
    api["sample::equal"](65568, 65536, 65552);
    return view.getUint8(65568);
  };
  for (const size of [0, 1, 7, 8, 16, 255, 256, 257, 511, 1024]) {
    const end = view.byteLength;
    const right = new Uint8Array(view.buffer, end - size, size);
    const left = new Uint8Array(view.buffer, end - size * 2, size);
    right.fill(255);
    left.fill(255);
    view.setBigUint64(65536, BigInt(left.byteOffset), true);
    view.setBigUint64(65552, BigInt(right.byteOffset), true);
    view.setBigUint64(65544, BigInt(size), true);
    view.setBigUint64(65560, BigInt(size), true);
    assert.equal(equal(), 1, `equal at ${size}`);
    for (let i = 0; i < size; i++) {
      right[i] = 1;
      assert.equal(equal(), 0, `mismatch at ${i} of ${size}`);
      right[i] = 255;
    }
    if (size) {
      view.setBigUint64(65560, BigInt(size - 1), true);
      assert.equal(equal(), 0);
    }
  }
});

test("scalar and memory exports agree on unsigned division, remainder, and widening", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-arithmetic-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "arithmetic.wasm");
  for (const flags of [[], ["--memory"], ["--compact"]]) {
    execFileSync("tools/rt2wasm.sh", [
      ...flags, "test/arithmetic.rt", "math", file, "divide", "remainder", "widen",
    ]);
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file))).exports;
    const base = api.__input_base?.value ?? 65536;
    const view = api.memory && new DataView(api.memory.buffer);
    function compute(name, n, d) {
      const fn = api["math::" + name];
      if (!view) return fn(n, d) >>> 0;
      view.setUint32(base, n, true);
      view.setUint32(base + 4, d, true);
      fn(base + 8, base, base + 4);
      return view.getUint32(base + 8, true);
    }
    for (const n of [0, 1, 255, 65536, 0x80000000, 0xffffffff]) {
      for (const d of [0, 1, 3, 65535, 0x80000000, 0xffffffff]) {
        assert.equal(compute("divide", n, d), d ? Math.floor(n / d) : 0);
        assert.equal(compute("remainder", n, d), d ? n % d : 0);
      }
    }
    for (let n = 0; n < 256; n++) assert.equal(compute("widen", n, 0), n);
  }
});

test("direct scalar calls keep narrow casts and full u64 bits behind the address ABI", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-values-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "values.wasm");
  execFileSync("tools/rt2wasm.sh", [
    "--compact", "test/values.rt", "values", file, "low_equals", "choose", "after_branch",
  ]);
  const wat = readFileSync(join(dir, "values.wat"), "utf8");
  assert.doesNotMatch(wat, /memory\.copy/);
  assert.doesNotMatch(wat, /\$compare|\$addr|i32\.sub/);
  const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file))).exports;
  const view = new DataView(api.memory.buffer);
  const base = api.__input_base.value;
  for (const n of [0, 255, 256, 0x80000042, 0xffffffff]) {
    view.setUint32(base, n, true);
    for (const small of [0, 1]) {
      view.setUint8(base + 4, small);
      api["values::after_branch"](base + 8, base, base + 4);
      assert.equal(view.getUint32(base + 8, true), small ? 1 : n & 255);
    }
    view.setUint8(base + 4, n);
    api["values::low_equals"](base + 5, base, base + 4);
    assert.equal(view.getUint8(base + 5), 1);
    view.setUint8(base + 4, n + 1);
    api["values::low_equals"](base + 5, base, base + 4);
    assert.equal(view.getUint8(base + 5), 0);
  }
  const a = 0xffffffffffffffffn;
  const b = 0x8000000000000011n;
  for (const first of [0, 1]) {
    view.setBigUint64(base, a, true);
    view.setBigUint64(base + 8, b, true);
    view.setUint8(base + 16, first);
    // Write over one of the inputs only after both arguments have been read.
    api["values::choose"](base, base, base + 8, base + 16);
    assert.equal(view.getBigUint64(base, true), first ? a : b);
  }
});

test("multi-value calls preserve field order, packed tuples, and large memory results", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-aggregates-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "groups.wasm");
  execFileSync("tools/rt2wasm.sh", [
    "--compact", "test/aggregates.rt", "groups", file, "cycle", "swap", "wide",
  ]);
  const wat = readFileSync(join(dir, "groups.wat"), "utf8");
  assert.match(wat, /\(result i64\)( \(result i64\)){3}/);
  const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file))).exports;
  const base = api.__input_base.value;
  const view = new DataView(api.memory.buffer);
  const values = [1n, 0x8000000000000000n, 0xffffffffffffffffn, 42n];
  const read = n => Array.from({ length: n }, (_, i) => view.getBigUint64(base + 8 * i, true));
  for (const turns of [0, 1, 2, 3, 4, 255]) {
    values.forEach((v, i) => view.setBigUint64(base + 8 * i, v, true));
    view.setUint8(base + 40, turns);
    api["groups::cycle"](base, base, base + 40);
    assert.deepEqual(read(4), values.map((_, i) => values[(i + turns) % 4]));
  }
  view.setBigUint64(base + 40, 99n, true);
  api["groups::wide"](base, base, base + 40);
  assert.deepEqual(read(5), [...values, 99n]);
  view.setBigUint64(base, 0x12345678ab987654n, true);
  api["groups::swap"](base, base);
  assert.deepEqual(read(2), [0xab98765412345678n, values[1]]);
});

test("five and six words stay in locals while seven retain the memory ABI", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-wide-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [[], ["--optimize"]]) {
    const out = join(dir, "wide.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "--compact", "test/aggregates.rt", "groups", out,
      "wide", "cycle_six", "seven"]);
    const wat = readFileSync(join(dir, "wide.wat"), "utf8");
    assert.match(wat, /(?:\(result i64\) ){5}\(result i64\)/);
    assert.match(wat, /i64\.store offset=40/);
    assert.match(wat, /memory\.copy .*i32.const 56/);
    assert.doesNotMatch(wat, /memory\.copy .*i32.const (40|48)\)\)/);
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(out))).exports;
    const base = api.__input_base.value;
    const view = new DataView(api.memory.buffer);
    const values = [0n, 1n << 63n, 2n ** 64n - 1n, 3n, 4n, 5n, 6n];
    const reset = () => values.forEach((v, i) => view.setBigUint64(base + 8 * i, v, true));
    const read = (at, n) => Array.from({ length: n }, (_, i) => view.getBigUint64(at + 8 * i, true));
    const six = values.slice(0, 6);
    for (const n of [0, 1, 5, 6, 255]) {
      reset();
      view.setUint8(base + 64, n);
      api["groups::cycle_six"](base + 8, base, base + 64);
      assert.deepEqual(read(base + 8, 6), six.slice(n % 6).concat(six.slice(0, n % 6)));
    }
    reset();
    api["groups::seven"](base, base, base + 48);
    assert.deepEqual(read(base, 7), [...six.slice(1), 0n, 6n]);
    for (const [fn, words, arg] of [["wide", 5, 32], ["cycle_six", 6, 64], ["seven", 7, 48]]) {
      reset();
      const last = view.byteLength - words * 8;
      const bytes = new Uint8Array(view.buffer, last);
      bytes.fill(173);
      // A wrapping i32.add could write earlier lanes at the start of memory.
      const low = new Uint8Array(view.buffer, 0, words * 8);
      const original = low.slice();
      for (const invalid of [last + 1, 0xfffffff8]) {
        assert.throws(() => api["groups::" + fn](invalid, base, base + arg), WebAssembly.RuntimeError);
        assert.ok(bytes.every(b => b === 173));
        assert.deepEqual(low, original);
      }
      api["groups::" + fn](last, base, base + arg);
      assert.ok(bytes.some(b => b !== 173));
    }
  }
});

test("bounded arithmetic omits redundant masks without changing any pair of input bytes", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-bounds-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "blend.wasm");
  execFileSync("tools/rt2wasm.sh", ["--memory", "test/arithmetic.rt", "math", file, "blend"]);
  assert.doesNotMatch(readFileSync(join(dir, "blend.wat"), "utf8"), /i64\.and/);
  const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(file))).exports;
  const bytes = new Uint8Array(api.memory.buffer, 65536, 3);
  for (let a = 0; a < 256; a++) {
    for (let b = 0; b < 256; b++) {
      bytes[0] = a;
      bytes[1] = b;
      api["math::blend"](65538, 65536, 65537);
      assert.equal(bytes[2], Math.floor((3 * a + b + 2) / 4));
    }
  }
});

test("bulk copies preserve overlap and trap on invalid lengths and addresses", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-copy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [[], ["--optimize"]]) {
    const out = join(dir, "copy.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "--compact", "test/slice.rt", "sample", out,
      "overwrite", "move_bytes"]);
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(out))).exports;
    const view = new DataView(api.memory.buffer);
    const base = api.__input_base.value;
    const write = (at, value) => view.setBigUint64(base + at, BigInt(value), true);
    const overwrite = () => api["sample::overwrite"](base + 64, base, base + 16);
    const move = (start, end, target) => {
      write(16, start);
      write(24, end);
      write(32, target);
      api["sample::move_bytes"](base + 64, base, base + 16, base + 24, base + 32);
    };
    for (const length of [0, 1, 7, 8, 31, 1024]) {
      const dst = new Uint8Array(view.buffer, view.byteLength - length);
      const src = new Uint8Array(view.buffer, base + 128, length);
      for (let i = 0; i < length; ++i) src[i] = (i * 13 + 7) & 255;
      write(0, dst.byteOffset);
      write(8, length);
      write(16, src.byteOffset);
      write(24, length);
      overwrite();
      assert.deepEqual(dst, src);
      write(24, length + 1);
      assert.throws(overwrite, WebAssembly.RuntimeError);
    }
    write(24, 1024);
    write(16, 2 ** 32 + base + 128);
    assert.throws(overwrite, WebAssembly.RuntimeError);
    write(16, base + 128);
    write(0, view.byteLength - 1023);
    assert.throws(overwrite, WebAssembly.RuntimeError);
    write(0, base + 128);
    write(8, 16);
    const bytes = new Uint8Array(view.buffer, base + 128, 16);
    for (const [start, end, target] of [[0, 12, 4], [4, 16, 0], [0, 16, 0], [16, 16, 16]]) {
      const expected = bytes.slice().copyWithin(target, start, end);
      move(start, end, target);
      assert.deepEqual(bytes, expected);
    }
    assert.throws(() => move(0, 16, 1), WebAssembly.RuntimeError);
  }
});

test("small byte arrays round-trip across Wasm words and ignore tuple padding", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-words-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [[], ["--optimize"]]) {
    const out = join(dir, "words.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "--compact", "test/words.rt", "words", out, "unpack", "shifted"]);
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(out))).exports;
    const base = api.__input_base.value;
    const data = new DataView(api.memory.buffer, base);
    const input = new Uint8Array(api.memory.buffer, base, 8);
    for (let n = 0; n < 256; n++) {
      for (let i = 0; i < input.length; i++) input[i] = (n + 73 * i) & 255;
      data.setBigUint64(16, 0xffffffffffff0000n | BigInt(n * 257), true);
      api["words::unpack"](base + 24, base, base + 8);
      assert.equal(data.getBigUint64(24, true), BigInt(data.getUint16(0, true)));
      assert.equal(data.getBigUint64(32, true), BigInt(data.getUint32(4, true)));
      assert.equal(data.getBigUint64(40, true), data.getBigUint64(0, false));
      assert.equal(data.getBigUint64(48, true), BigInt(n * 257));
      api["words::shifted"](base + 24, base);
      assert.equal(data.getUint8(24), (n << 3) & 255);
    }
  }
});

test("byte repeats and unsigned shifts preserve widths and enforce strict counts", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-fill-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [[], ["--optimize"]]) {
    const out = join(dir, "words.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "--compact", "test/words.rt", "words", out, "repeat", "extract"]);
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(out))).exports;
    const base = api.__input_base.value;
    const view = new DataView(api.memory.buffer, base);
    const filled = new Uint8Array(view.buffer, base + 16, 74);
    for (let byte = 0; byte <= 255; byte++) {
      view.setUint8(0, byte);
      api["words::repeat"](base + 16, base);
      assert.ok(filled.every(n => n === byte));
    }
    const value = 0xfedcba9876543210n;
    view.setBigUint64(0, value, true);
    for (let n = 0n; n <= 64n; n++) {
      view.setBigUint64(8, n, true);
      const run = () => api["words::extract"](base + 16, base, base + 8);
      if (n === 64n) {
        assert.throws(run, WebAssembly.RuntimeError);
      } else {
        run();
        assert.equal(view.getBigUint64(16, true), value >> n);
        assert.equal(view.getBigUint64(24, true), BigInt.asUintN(64, value << n));
        assert.equal(view.getBigUint64(32, true), value >> 57n);
      }
    }
  }
});

test("SIMD byte masks preserve lane order across 128-bit blocks", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-simd-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [[], ["--optimize"]]) {
    const out = join(dir, "simd.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "--compact", "test/simd.rt", "vectors", out, "high_bits", "population"]);
    assert.match(readFileSync(join(dir, "simd.wat"), "utf8"), /i64\.popcnt/);
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(out))).exports;
    const base = api.__input_base.value;
    const view = new DataView(api.memory.buffer, base);
    const bytes = new Uint8Array(view.buffer, view.byteLength + base - 64);
    view.setBigUint64(0, BigInt(bytes.byteOffset), true);
    view.setBigUint64(8, 64n, true);
    for (let i = 0; i <= 64; i++) {
      bytes.fill(127);
      if (i === 64) bytes.fill(255);
      else bytes[i] = 128;
      api["vectors::high_bits"](base + 16, base);
      const mask = i === 64 ? 0xffffffffffffffffn : 1n << BigInt(i);
      assert.equal(view.getBigUint64(16, true), BigInt.asUintN(16, mask | (mask >> 16n)));
      assert.equal(view.getBigUint64(24, true), BigInt.asUintN(32, mask));
      assert.equal(view.getBigUint64(32, true), mask);
      api["vectors::population"](base + 40, base + 32);
      assert.equal(view.getUint32(40, true), i === 64 ? 64 : 1);
      view.setBigUint64(32, (1n << BigInt(i)) - 1n, true);
      api["vectors::population"](base + 40, base + 32);
      assert.equal(view.getUint32(40, true), i);
    }
  }
});

test("SIMD words preserve wrapping arithmetic, independent shifts, and little-endian lanes", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-words-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [[], ["--optimize"]]) {
    const out = join(dir, "words.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "--compact", "test/simd.rt", "vectors", out, "shift_words", "sum_words"]);
    const wat = readFileSync(join(dir, "words.wat"), "utf8");
    for (const op of ["i32x4.mul", "i32x4.add", "i32x4.shr_u", "v128.and"]) assert.ok(wat.includes(op));
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(out))).exports;
    const base = api.__input_base.value + 1;
    const view = new DataView(api.memory.buffer, base);
    const words = [0xffffffff, 0x80000000, 0x01234567, 0x55555555];
    words.forEach((word, i) => view.setUint32(i * 4, word, true));
    for (const counts of [[0, 1, 17, 31], [32, 33, 63, 0xffffffff], [24, 24, 24, 24], [32, 32, 32, 32]]) {
      counts.forEach((count, i) => view.setUint32(16 + i * 4, count, true));
      api["vectors::shift_words"](base + 32, base, base + 16);
      words.forEach((word, i) => assert.equal(view.getUint32(32 + i * 4, true), (word * 3 + 7) >>> counts[i]));
    }
    for (const mask of [0, 0x00ff00ff, 0x80000000, 0xffffffff]) {
      view.setUint32(16, mask, true);
      api["vectors::sum_words"](base + 20, base, base + 16);
      assert.equal(view.getUint32(20, true), words.reduce((sum, word) => sum + (word & mask), 0) >>> 0);
    }
  }
});

test("SIMD calls use v128 internally and preserve address-based inputs and results", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-v128-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [[], ["--optimize"]]) {
    const out = join(dir, "simd.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "--compact", "test/simd.rt", "vectors", out, "merge", "update", "reverse", "fill",
      "add_bytes", "sub_bytes"]);
    const wat = readFileSync(join(dir, "simd.wat"), "utf8");
    assert.match(wat, /\(param \$v0_0 v128\)/);
    assert.match(wat, /\(result v128\)/);
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(out))).exports;
    const base = api.__input_base.value;
    const data = new Uint8Array(api.memory.buffer, base);
    assert.match(wat, /i8x16\.add/);
    assert.match(wat, /i8x16\.sub/);
    // Exercise all 65,536 pairs, including underflow and overflow at block edges.
    for (let x = 0; x < 256; x++) {
      data.fill(x, 0, 64);
      for (let y = 0; y < 256; y += 64) {
        for (let i = 0; i < 64; i++) data[64 + i] = y + i;
        api["vectors::add_bytes"](base + 128, base, base + 64);
        api["vectors::sub_bytes"](base + 192, base, base + 64);
        for (let i = 0; i < 64; i++) {
          assert.equal(data[128 + i], (x + y + i) & 255);
          assert.equal(data[192 + i], (x - y - i) & 255);
        }
      }
    }
    for (let i = 0; i < 128; i++) data[i] = (i * 17 + 33) & 255;
    const expected = data.slice(0, 64).map((v, i) => v | data[64 + i]);
    // Deliberately overlap the output with both input ranges.
    api["vectors::merge"](base + 31, base, base + 64);
    assert.deepEqual(data.slice(31, 95), expected);
    assert.throws(() => api["vectors::merge"](base, data.buffer.byteLength - 63, base), WebAssembly.RuntimeError);
    data.set(expected, 0);
    new DataView(data.buffer).setBigUint64(base + 96, BigInt(base), true);
    data[104] = 0x55;
    api["vectors::update"](base + 128, base + 96, base + 104);
    assert.deepEqual(data.slice(0, 32), expected.slice(0, 32).map(v => v | 0x55));
    assert.equal(data[32], 0x55);
    assert.deepEqual(data.slice(33, 64), expected.slice(33, 64));
    const reversed = data.slice(33, 49).reverse();
    api["vectors::reverse"](base + 33, base + 33);
    assert.deepEqual(data.slice(33, 49), reversed);
    api["vectors::fill"](base + 11, base + 104);
    assert.deepEqual(data.slice(11, 75), new Uint8Array(64).fill(0x55));
  }
});

test("parser operations preserve signed lanes, saturated sums, and repeated records", t => {
  const dir = mkdtempSync(join(tmpdir(), "parser-ops-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [[], ["--optimize"]]) {
    const out = join(dir, "ops.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "--compact", "test/parser-ops.rt", "ops", out,
      "masks", "bounds", "repeated"]);
    const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(out))).exports;
    const base = api.__input_base.value;
    const view = new DataView(api.memory.buffer, base);
    const words = n => Array.from({ length: n }, (_, i) => view.getBigUint64(8 * i, true));
    const bytes = new Uint8Array(view.buffer, view.buffer.byteLength - 32);
    view.setBigUint64(96, BigInt(bytes.byteOffset), true);
    view.setBigUint64(104, 32n, true);
    for (let start = 0; start < 256; start++) {
      for (let i = 0; i < 32; i++) bytes[i] = start + i;
      const mask = test => bytes.reduce((m, b, i) => m | (BigInt(test(b)) << BigInt(i)), 0n);
      api["ops::masks"](base, base + 96);
      assert.deepEqual(words(4), [mask(b => b > 31 && b < 128), mask(b => b >= 128 && b < 192),
        mask(b => b <= 127), mask(b => b === 255)]);
    }
    const max = (1n << 64n) - 1n;
    for (const [a, b, x, y] of [[max, 7n, -1, 0], [0n, max, 0, -1], [7n, 5n, -2147483648, 2147483647]]) {
      view.setBigUint64(96, a, true);
      view.setBigUint64(104, b, true);
      view.setInt32(112, x, true);
      view.setInt32(116, y, true);
      api["ops::bounds"](base, base + 96, base + 104, base + 112, base + 116);
      assert.deepEqual(words(3), [a + b > max ? max : a + b, a > b ? a : b, max ^ a]);
      assert.equal(view.getUint8(24), Number(x < y));
      api["ops::repeated"](base, base + 96);
      assert.deepEqual(words(10), Array(5).fill([a, max ^ a]).flat());
    }
  }
});

test("arena exports reclaim scratch after success, exhaustion, and traps", t => {
  const dir = mkdtempSync(join(tmpdir(), "wasm-arena-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const flags of [["--arena"], ["--optimize", "--arena"], ["--arena-small"], ["--optimize", "--arena-small"]]) {
    const small = flags.includes("--arena-small");
    const capacity = small ? 32768 : 98304;
    const out = join(dir, "arena.wasm");
    execFileSync("tools/rt2wasm.sh", [...flags, "test/arena.rt", "scratch", out, "grow", "fits", "recycle"]);
    const module = new WebAssembly.Module(readFileSync(out));
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    const api = new WebAssembly.Instance(module).exports;
    const base = api.__input_base.value;
    const view = new DataView(api.memory.buffer, base);
    assert.equal(view.byteLength, 32768);
    assert.equal(api.memory.buffer.byteLength, (small ? 2 : 3) * 65536);
    const call = (name, n) => {
      view.setBigUint64(48, BigInt(n), true);
      api["scratch::" + name](base, base + 48);
      assert.equal(view.getBigUint64(48, true), BigInt(n));
    };
    for (const n of [capacity, capacity + 1, 2 ** 32, capacity]) {
      call("fits", n);
      assert.equal(view.getUint8(0), Number(n <= capacity));
    }
    call("recycle", small ? 12000 : 45000);
    assert.equal(view.getUint8(0), Number(!small));
    assert.throws(() => call("grow", capacity), WebAssembly.RuntimeError);
    for (let i = 0; i < 8; i++) {
      call("grow", small ? 4000 : 10000);
      assert.deepEqual([0, 8, 16].map(offset => view.getBigUint64(offset, true)),
        [0x123456789abcdef0n, 42n, 2n]);
    }
  }
});
