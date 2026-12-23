import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { groupWindow } from "../examples/groups/http.js";

const load = path => new WebAssembly.Module(readFileSync(path));
const module = load("build/groups-ordered.wasm");

function comparator(binary, reference, ordered, groups) {
  const api = new WebAssembly.Instance(binary).exports;
  const base = api.__input_base.value;
  const view = new Uint32Array(api.memory.buffer, base);
  const input = new Uint8Array(api.memory.buffer, base + 576, groupWindow);
  view[136] = input.byteOffset;
  return bytes => {
    input.set(bytes);
    view[138] = bytes.length;
    const run = name => {
      api["akashi::" + name + "::aggregate"](base, base + 544);
      return view.slice(0, 2 + groups * 8);
    };
    const expected = run(reference);
    const actual = run(ordered);
    if (!Buffer.from(actual.buffer).equals(Buffer.from(expected.buffer))) {
      assert.deepEqual(actual, expected, bytes.toString("hex"));
    }
    return actual;
  };
}

test("ordered matching agrees on all byte replacements, deletions, and truncations", () => {
  const compare = comparator(module, "g16", "ordered", 16);
  const row = Buffer.from('{"cached":false,"status":299,"duration_ms":109}  \r');
  for (let i = 0; i < row.length; i++) {
    compare(row.subarray(0, i));
    compare(Buffer.concat([row.subarray(0, i), row.subarray(i + 1)]));
    const changed = Buffer.from(row);
    for (let b = 0; b < 256; b++) {
      changed[i] = b;
      compare(changed);
    }
  }
});

test("fallback preserves first occurrences and validates numeric and nested suffixes", () => {
  const compare = comparator(module, "g16", "ordered", 16);
  const a = '"cached":false', b = '"status":200', c = '"duration_ms":7';
  for (const fields of [[a,b,c], [a,c,b], [b,a,c], [b,c,a], [c,a,b], [c,b,a]]) {
    for (const extra of ['"cached":true', '"status":500', '"duration_ms":8', '"x":{"y":[1,"é",false]}',
      '"x":[1,]', '"x":"\\ud800"', '"status":2e2', '"durati\\u006fn_ms":9', '"x":-3.1e-5']) {
      for (let i = 0; i <= 3; i++) {
        const list = fields.slice();
        list.splice(i, 0, extra);
        compare(Buffer.from("{" + list.join(",") + "}"));
      }
    }
  }
  for (const token of ["0", "00", "01", "1", "12", "123", "999", "1000", "4294967295", "4294967296",
    "9999999999999999", "200e0", "1.0", "200.", "-1", "null", "true", '"7"', "", " 7 ", "7\t", "7/"]) {
    compare(Buffer.from(`{${a},${b},"duration_ms":${token}}`));
    compare(Buffer.from(`{${a},"status":${token},${c}}`));
  }
  for (const row of ['{"c\\u0061ched":false,"st\\u0061tus":201,"duration_ms":7}',
    ' { "cached" : false, "status":200, "duration_ms":7 }\r',
    `{${a},${b},${c},"duration_ms":22}`, `{${a},${b},${c}}` + " ".repeat(129)]) {
    assert.equal(compare(Buffer.from(row))[6], 7);
  }
});

test("ordered matching generalizes to short, exact-width, and long names and u32 values", t => {
  const dir = mkdtempSync(join(tmpdir(), "ordered-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [];
  for (const [name, key] of [["short", "n"], ["long", "long_measurement_name"]]) {
    for (const suffix of ["", "fast"]) {
      const file = join(dir, name + suffix + ".rt");
      writeFileSync(file, `#![dialect(Rattle)]
crate::event_schema!(b"x" in 0..=4294967295 && b"verified" == true && b"abcde" in 0..=99,
    stats b"${key}" by [0..=4294967295]${suffix ? ", ordered" : ""});
`);
      files.push(file);
    }
  }
  const wasm = join(dir, "custom.wasm");
  execFileSync("bash", ["tools/json.sh", "--groups-hybrid", wasm, ...files]);
  const binary = load(wasm);
  for (const [name, key] of [["short", "n"], ["long", "long_measurement_name"]]) {
    const compare = comparator(binary, name, name + "fast", 1);
    for (const n of [0, 1, 12, 123, 1000, 4294967295]) {
      const row = JSON.stringify({ x: n, verified: true, abcde: 21, [key]: n });
      assert.equal(compare(Buffer.from(row))[6], n);
      assert.equal(compare(Buffer.from(row + "     "))[6], n);
      assert.equal(compare(Buffer.from(row.replace("true", "false")))[2], 0);
      assert.equal(compare(Buffer.from(row.replace("21,", "121,")))[2], 0);
    }
  }
});
