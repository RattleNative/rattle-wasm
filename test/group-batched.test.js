import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { comparator } from "./group-comparator.js";

const module = new WebAssembly.Module(readFileSync("build/groups-batched.wasm"));
const compare = comparator(module, "ordered", "batched", 16);
const row = (duration_ms, status = 200) => JSON.stringify({ cached: false, status, duration_ms });

test("each SIMD lane agrees with ordered matching under every single-byte substitution", () => {
  const rows = [row(7), row(16, 299), row(103, 221), row(159)].map(s => s.padEnd(63));
  const bytes = Buffer.from(rows.join("\n") + "\n");
  const answer = compare(bytes);
  assert.equal(answer[0], 4);
  assert.deepEqual([...answer.slice(-8)], [4, 0, 285, 0, 7, 0, 159, 0]);
  for (let i = 0; i < bytes.length; i++) {
    const old = bytes[i];
    for (let b = 0; b < 256; b++) {
      bytes[i] = b;
      compare(bytes);
    }
    bytes[i] = old;
    compare(bytes.subarray(0, i));
    compare(Buffer.concat([bytes.subarray(0, i), bytes.subarray(i + 1)]));
  }
});

test("a fallback or short tail cannot discard adjacent readings or a pending LF", () => {
  const rows = [row(0), row(9), row(10), row(99), row(100), row(999), row(4294967295),
    row(12, 199), row(101, 300), row(36).replace("false", "true"),
    '{"duration_ms":11,"status":202,"cached":false}', row(87) + "\t\r",
    row(58).slice(0, -1) + ',"duration_ms":8}', row(78).replace("78", "078"),
    row(1).replace("1}", " 2 }"), row(8) + "x", row(7).replace("7}", "7.0}"),
    row(69).replace("duration", "durat\\u0069on"), "", " ", "{}", "\r", row(2).padEnd(180)];
  const batch = [row(132), row(44), row(3), row(53)];
  for (const item of rows) {
    for (let lane = 0; lane < 4; lane++) {
      const input = batch.with(lane, item).concat(rows);
      for (let tail = 0; tail < 4; tail++) {
        compare(Buffer.from(input.concat(batch.slice(0, tail)).join("\n")));
      }
    }
  }
});

test("cumulative bins preserve inclusive endpoints and propagate extrema across gaps", () => {
  const prefix = comparator(module, "ordered", "prefix", 16);
  for (let n = 0; n <= 160; n++) {
    prefix(Buffer.from(row(n)));
    prefix(Buffer.from([159, n, n, 0, 160, 4294967295].map(v => row(v)).join("\n")));
  }
  prefix(Buffer.from(""));
  prefix(Buffer.from([113, 15, 15, 86, 29].map(v => row(v)).join("\n")));
  prefix(Buffer.from(row(13, 500) + "\n{}\n" + row(2).replace("false", "true")));
});

test("the three routes agree under concurrent fixed and variable length uploads", async () => {
  const { cases } = await import("../bench/groups/batched-cases.js");
  const { orderedWorker } = await import("../bench/groups/ordered-probe.js");
  const { transferReader } = await import("./transfer-reader.js");
  const { selectInputs } = await import("../bench/staging/stats.js");
  const { selectedVariants } = await import("../bench/staging/variants.js");
  const app = orderedWorker(module, cases);
  const args = ["--group-batched"];
  assert.deepEqual(selectedVariants(args), ["phases"]);
  const inputs = selectInputs(args);
  assert.equal(new Set(inputs.map(f => f.body)).size, 2);
  assert.equal(new Set(inputs.map(f => f.expected.trim())).size, 1);
  assert.equal(new Set(inputs.map(f => f.expected.length)).size, 6);
  assert.equal(new Set(inputs[3].body.trimEnd().split("\n").slice(0, -1).map(line => line.length)).size, 2);
  await Promise.all(inputs.map(async ({ path, body, expected }, i) => {
    assert.equal(body, inputs[i < 3 ? 0 : 3].body);
    assert.equal(body.length, 256 * 1024);
    const req = new Request("https://example.org" + path, {
      method: "POST", headers: { "Content-Length": String(body.length) },
    });
    Object.defineProperty(req, "body", { value: transferReader(Buffer.from(body)) });
    const res = await app.fetch(req);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), expected);
  }));
});

function temporaryBuild(t) {
  const dir = mkdtempSync(join(tmpdir(), "group-batched-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { file: join(dir, "ordered.rt"), binary: join(dir, "probe.wasm") };
}

test("the SIMD path decodes each lane and retries only the affected rows", t => {
  const { file, binary } = temporaryBuild(t);
  // Substitute a sentinel for the slow path to detect accidental full fallback.
  // Write each decoded value to its own word in the order seen.
  writeFileSync(file, `#![dialect(Rattle)]
pub fn read_ordered(_: &[u8]) -> u64 { 9999 }
pub fn ranges() -> [u64; 33] { [0; 33] }
pub fn aggregate(_: &[u8]) -> [u64; 65] { [0; 65] }
pub fn accumulate(out: &mut [u64; 65], value: u64) {
    out[1] += 1;
    out[1 + out[1] as usize] = value;
}
`);
  execFileSync("bash", ["tools/json.sh", "--groups-hybrid", binary, file, "bench/groups/batched.rt"]);
  const api = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(binary))).exports;
  const base = api.__input_base.value;
  const probe = lines => {
    const body = Buffer.from(lines.join("\n"));
    new Uint8Array(api.memory.buffer, base + 576).set(body);
    new Uint32Array(api.memory.buffer, base + 544, 4).set([base + 576, 0, body.length, 0]);
    api["akashi::batched::aggregate"](base, base + 544);
    return [...new BigUint64Array(api.memory.buffer, base, 2 + lines.length)].map(Number);
  };
  const rows = [row(0), row(92, 299), row(193), row(999)];
  assert.deepEqual(probe(rows), [4, 4, 0, 92, 193, 999]);
  for (let i = 0; i < 4; i++) {
    for (const miss of [row(1000), row(2, 301), row(58).replace("58", "5x"), row(1) + "x"]) {
      assert.deepEqual(probe(rows.with(i, miss)), [4, 4, ...[0, 92, 193, 999].with(i, 9999)]);
    }
  }
});

test("prefix reduction checks its schema and handles a full u32 upper bound", t => {
  const { file, binary } = temporaryBuild(t);
  const compile = ranges => {
    writeFileSync(file, `#![dialect(Rattle)]
crate::event_schema!(b"ok" == true, stats b"n" by [${ranges}], ordered);
`);
    return spawnSync("bash", ["tools/json.sh", "--groups-hybrid", binary, file, "bench/groups/prefix.rt"],
      { encoding: "utf8" });
  };
  const valid = compile("0..=2147483647, 0..=4294967295");
  assert.equal(valid.status, 0, valid.stderr);
  const check = comparator(new WebAssembly.Module(readFileSync(binary)), "ordered", "prefix", 2);
  const values = [2147483647, 2147483648, 4294967295, 4294967295, 4294967296];
  check(Buffer.from(values.map(n => JSON.stringify({ ok: true, n })).join("\n")));
  for (const ranges of ["0..=9, 0..=20", "1..=9, 0..=19"]) {
    const result = compile(ranges);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /width/);
  }
});
