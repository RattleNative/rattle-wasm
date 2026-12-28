import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { compareLines } from "./line-comparator.js";

compareLines(false, true);

function compile(t, sources) {
  const dir = mkdtempSync(join(tmpdir(), "group-simd-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const output = join(dir, "report.wasm");
  const paths = Object.entries(sources).map(([name, source]) => {
    const file = join(dir, name + ".rt");
    writeFileSync(file, '#![dialect(Rattle)]\n' + source);
    return file;
  });
  const result = spawnSync("bash", ["tools/json.sh", "--groups-hybrid", output, ...paths], { encoding: "utf8" });
  return { ...result, output };
}

const schemas = [
  { keys: ["ready", "grade", "size"], expected: true, lo: 17, hi: 315, step: 25, groups: 4 },
  { keys: ["property_flag", "property_code", "property_size"], expected: false, lo: 0, hi: 999, step: 1000, groups: 1 },
];

function schema({ keys: [flag, code, amount], expected, lo, hi, step, groups }) {
  const bounds = Array.from({ length: groups }, (_, i) => "0..=" + ((i + 1) * step - 1));
  return `crate::event_schema!(b"${flag}" == ${expected} && b"${code}" in ${lo}..=${hi}, stats b"${amount}" by [${bounds}], simd);`;
}

test("generated probes consume all six key orders across predicates, widths and histogram limits", t => {
  // Expose probe results only in the test build so fallback cannot hide missed hits.
  const sources = {};
  for (const [i, plan] of schemas.entries()) {
    sources["plan" + i] = schema(plan);
    sources["inspect" + i] = `pub fn aggregate(bytes: &[u8]) -> [u64; 2] {
        let (size, bin) = crate::plan${i}::probe(bytes);
        [size as u64, bin as u64]
    }
    pub fn ranges() -> [u64; 2] { [0, 0] }`;
  }
  const result = compile(t, sources);
  assert.equal(result.status, 0, result.stderr);
  const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(result.output))).exports;
  const base = api.__input_base.value;
  const memory = api.memory.buffer;
  const input = new Uint8Array(memory, base + 576, 16384);
  function run(name, text, n) {
    const length = new TextEncoder().encodeInto(text, input).written;
    assert.equal(length, text.length);
    new Uint32Array(memory, base + 544, 4).set([input.byteOffset, 0, length, 0]);
    api["akashi::" + name + "::aggregate"](base, base + 544);
    return Array.from(new BigUint64Array(memory, base, n), Number);
  }
  for (const [i, { keys, expected, lo, hi, groups, step }] of schemas.entries()) {
    const end = groups * step;
    const probe = text => run("inspect" + i, text + " ".repeat(80), 2);
    for (const order of ["012", "021", "102", "120", "201", "210"]) {
      let rows = "";
      const values = [];
      for (const flag of [true, false]) {
        for (const code of [0, 9, 16, 17, 100, 315, 316, 999, 1000, 4294967295]) {
          for (const amount of [0, 1, 24, 25, 99, 100, 999, 1000, 4294967295]) {
            const row = Object.fromEntries([...order].map(j => [keys[j], [flag, code, amount][j]]));
            const line = JSON.stringify(row) + "\n";
            const accept = flag === expected && code >= lo && code <= hi && amount < end;
            assert.deepEqual(probe(line), [line.length, accept ? amount : end], line);
            if (accept) values.push(amount);
            rows += line;
          }
        }
      }
      const answer = [180];
      for (let j = 1; j <= groups; j++) {
        const hits = values.filter(n => n < j * step);
        answer.push(hits.length, hits.reduce((a, b) => a + b, 0), Math.min(...hits), Math.max(...hits));
      }
      assert.deepEqual(run("plan" + i, rows, answer.length), answer);
    }
  }
  for (const row of ['"grade":99,"size":1,"grade":2', '"size":1,"size":2,"ready":true',
    '"ready":true,"ready":true,"size":1', '"grade":099,"ready":true,"size":2',
    '"size":1,"grade":200,"ready":true,"extra":3', '"size":1,"ready":truX,"grade":200']) {
    assert.equal(run("inspect0", "{" + row + "}\n" + " ".repeat(80), 2)[0], 0);
  }
});

test("SIMD schemas reject unsupported key lengths, predicates and histogram shapes", t => {
  const base = schema(schemas[0]);
  for (const source of [base.replace("ready", "a_key_too_long"), base.replace("315", "1000"),
    base.replace("49", "48"), schema({ ...schemas[1], step: 1001 })]) {
    const result = compile(t, { invalid: source });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /computing this constant panics/);
  }
});
