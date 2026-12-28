import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { groupWindow } from "../examples/groups/http.js";
import { wireInputs, wireRows } from "../bench/groups/wire-inputs.js";
import { lineWorker } from "../bench/groups/runtime.js";
import { lineInputs, rotateKeys } from "../bench/groups/line-inputs.js";
import { runtimeInputs } from "../bench/groups/runtime-inputs.js";
import { transferReader } from "./transfer-reader.js";
import { ranges } from "../bench/groups/limits.js";

function bind(file, prefix, pages) {
  const module = new WebAssembly.Module(readFileSync("build/" + file + ".wasm"));
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base.value;
  const mem = api.memory.buffer;
  const input = new Uint8Array(mem, base + 576, groupWindow);
  const descriptor = new Uint32Array(mem, base + 544, 4);
  const result = new BigUint64Array(mem, base, 65);
  const aggregate = api[prefix + "::aggregate"];
  api[prefix + "::ranges"](base);
  assert.deepEqual([...result.slice(0, 33)], [16, ...ranges(16).flat()].map(BigInt));
  return bytes => {
    descriptor.set([input.byteOffset, 0, bytes.length, 0]);
    input.set(bytes);
    aggregate(base, base + 544);
    assert.equal(api.memory.buffer.byteLength, pages * 65536);
    assert.ok(bytes.equals(input.subarray(0, bytes.length)));
    return result;
  };
}

export function compareLines(rason, generated = false) {
  const file = generated ? "groups-generated" : "groups-lines";
  const name = generated ? "Generated" : rason ? "Rason" : "Akashi";
  const control = bind(file, "akashi::auto16", 1);
  const reduce = rason ? bind("rason-lines", "rason::lines", 2)
    : bind(file, generated ? "akashi::generated" : "akashi::lines", 1);
  const record = '{"cached":false,"status":200,"duration_ms":';
  function compare(bytes) {
    const expected = control(bytes);
    const actual = reduce(bytes);
    if (!actual.every((n, i) => n === expected[i])) assert.deepEqual([...actual], [...expected], bytes.toString("hex"));
  }

  test(name + " preserves reports across interleaved uploads and every fallback layout", async () => {
    const module = new WebAssembly.Module(readFileSync("build/" + (rason ? "rason-lines" : file) + ".wasm"));
    const routes = generated ? ["generated"] : rason ? ["rasonrows"] : ["ordered", "simdrows"];
    const cases = lineInputs(16384, generated);
    const live = runtimeInputs(generated).filter(c => !c.label.endsWith("-warm"));
    for (const [i, input] of live.entries()) {
      const fixture = generated && i === 1 ? cases.at(-1) : cases[i];
      assert.ok(input.json.body.equals(fixture.json.body));
      assert.equal(input.expected, cases[i].expected);
    }
    for (const variant of routes) {
      const worker = lineWorker(module, variant);
      async function upload(bytes, status, expected) {
        const req = new Request("https://example.org/events", {
          method: "POST", headers: { "Content-Length": String(bytes.length) },
        });
        const body = transferReader(bytes);
        Object.defineProperty(req, "body", { value: body });
        const res = await worker.fetch(req);
        assert.equal(res.status, status);
        assert.equal(await res.text(), expected);
        assert.ok(body.released);
        return res.headers.get("X-Stage-Spare");
      }
      await Promise.all(cases.map(c => upload(c.json.body, 200, c.expected)));
      assert.equal(await upload(cases[0].json.body, 200, cases[0].expected), "hit");
      await upload(Buffer.alloc(groupWindow, 32), 413, "");
      await upload(cases[1].json.body, 200, cases[1].expected);
    }
  });

  test(name + " matches ordered semantics across byte substitutions and every prefix", t => {
    let checked = 0;
    const lines = [record + "159}", (record + "7}").padEnd(63), record.replace("false", "true") + "10}"];
    if (generated) {
      const row = JSON.parse(lines[0]);
      for (let i = 1; i < 6; i++) lines.push(JSON.stringify(rotateKeys(row, i)));
      assert.equal(new Set(lines).size, 8);
    }
    for (const line of lines) {
      // A following row keeps every byte of the first row inside the SIMD probe.
      const bytes = Buffer.from(line + "\n" + record + "1}\n");
      for (let i = 0; i <= bytes.length; i++) compare(bytes.subarray(0, i));
      for (let i = 0; i <= line.length; i++) {
        const original = bytes[i];
        for (let v = 0; v < 256; v++) {
          bytes[i] = v;
          compare(bytes);
          checked++;
        }
        bytes[i] = original;
      }
    }
    t.diagnostic("Single-byte edits checked " + checked);
  });

  test(name + " isolates malformed, reordered and escaped rows from adjacent hits", () => {
    const rows = ["", "\r", record + "8}\r", record + "9}", record + '12,"duration_ms":4}',
      record + '13,"other":[1,true,{"x":1}]}', record + '14,"other":[1,]}',
      '{"duration_ms":83,"status":299,"cached":false}', record.replace("cached", "cach\\u0065d") + "77}",
      record + "1}x", record + "7}".padEnd(20) + "x", record + "1}\n" + record + "2}"];
    for (const n of ["0", "00", "010", "10", "159", "160", "999", "1000", "4294967295", "4294967296",
      "12345678901", "-1", "9e1", "8.9", "null"]) rows.push(record + n + "}");
    const text = rows.flatMap(row => [record + "9}", row]).join("\n");
    compare(Buffer.from(text));
    compare(Buffer.alloc(groupWindow, 10));
    compare(Buffer.from((record + "9}").padEnd(groupWindow - 1) + "\n"));
    compare(Buffer.from(text + "\n"));
  });

  test(name + " matches independent cumulative totals for canonical and padded rows", () => {
    const edges = [];
    for (const cached of [false, true]) {
      for (const status of [100, 199, 200, 299, 300, 999]) {
        for (const duration_ms of [0, 1, 9, 10, 99, 100, 159, 160, 16384, 4294967295]) {
          edges.push({ cached, status, duration_ms });
        }
      }
    }
    for (const rows of [edges, wireRows().slice(0, 500), wireRows(true).slice(0, 500)]) {
      const answer = JSON.parse(wireInputs(rows, 0, 1)[0].expected);
      const words = [rows.length, ...answer.groups.flatMap(g => [g.count, g.sum, g.min ?? 0, g.max ?? 0])].map(BigInt);
      for (const width of [0, 63]) {
        const data = Buffer.from(rows.map(row => JSON.stringify(row).padEnd(width) + "\n").join(""));
        assert.deepEqual([...reduce(data)], words);
      }
    }
  });
}
