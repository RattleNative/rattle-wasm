import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createTestHarness } from "wrangler";

const wasm = name => new WebAssembly.Module(readFileSync(`build/${name}.wasm`));
const grammar = wasm("grammar");
const native = execFileSync("build/native/oracle");
const tableSize = 2 * 256 ** 2 + 2 * 256;
const server = createTestHarness({ workers: [{ configPath: "./wrangler.jsonc" }] });

let origin;
before(async () => { origin = (await server.listen()).url; });
after(async () => { await server.close(); });

for (const [name, module] of [["grammar", grammar], ["linked", wasm("linked")]]) {
  test(name + " agrees with native Rattle on all 131584 scalar inputs", () => {
    assert.deepEqual(WebAssembly.Module.imports(module), []);
    checkGrammar(new WebAssembly.Instance(module).exports);
  });
}

function checkGrammar(exports) {
  let i = 0;
  for (const name of ["advance", "string_step", "marker", "space"]) {
    const fn = exports["akashi::grammar::" + name];
    const count = ["advance", "string_step"].includes(name) ? 65536 : 256;
    for (let n = 0; n < count; n++) {
      const value = count === 256 ? fn(n) : fn(n >> 8, n & 255);
      assert.equal(value, native[i], `${name} at input ${n}`);
      i++;
    }
  }
  assert.equal(i, tableSize);
}

test("the application only imports the four Rattle functions", () => {
  const imports = WebAssembly.Module.imports(wasm("akashi"));
  assert.ok(imports.every(i => i.module === "rattle" && i.kind === "function"));
  assert.deepEqual(imports.map(i => i.name).sort(), WebAssembly.Module.exports(grammar).map(i => i.name).sort());
});

test("reject unsupported slice ABI and missing exports without partial output", () => {
  for (const [name, reason] of [["grammar::valid", /unsupported scalar/], ["absent", /missing function/]]) {
    const result = spawnSync((process.env.RATTLE_WASM_SDK ?? "build/sdk") + "/mir2wat", ["build/grammar.mir", "akashi::grammar::space", "akashi::" + name]);
    assert.equal(result.status, 1);
    assert.match(result.stderr.toString(), reason);
    assert.equal(result.stdout.length, 0);
  }
});

test("eight Worker responses match Service::request on x86-64", async () => {
  const expected = native.subarray(tableSize).toString().trimEnd().split("\n");
  const cases = [
    ["/health"], ["/api/42?q=test"], ["/api/a%2Fb"], ["/api/"],
    ["/size", "雪😀"], ["/info/a?q=A+B%26C"],
    ["/valid-json", String.raw`{"a":1.2e-1,"b":"\uD83D\uDE00"}`],
    ["/valid-json", "[01]"],
  ];
  assert.equal(expected.length, cases.length);
  for (const [i, [path, body]] of cases.entries()) {
    const r = await server.fetch(path, body === undefined ? {} : { method: "POST", body });
    assert.equal(r.status + " " + await r.text(), expected[i], path);
  }
});

test("headers, query decoding, text and JSON content types", async () => {
  const r = await server.fetch("/info/123?q=A+B%26C&q=ignored", { headers: { "X-Trace": "trace-id" } });
  assert.equal(r.headers.get("x-trace"), "trace-id");
  assert.equal(r.headers.get("content-type"), "application/json");
  assert.deepEqual(await r.json(), { id: "123", q: "A B&C" });
  const text = await server.fetch("/health");
  assert.equal(text.headers.get("content-type"), "text/plain; charset=UTF-8");
  assert.equal(await text.text(), "ok");
});

test("JSON handling covers escapes, invalid UTF-8 and exponent syntax", async () => {
  for (const [body, status] of [
    ['{"a": [true, null, -1e+2]}', 200], [String.raw`"\ud800"`, 400],
    ["1e-", 400], [new Uint8Array([34, 255, 34]), 400], ["", 400],
  ]) {
    const r = await server.fetch("/valid-json", { method: "POST", body });
    assert.equal(r.status, status);
    assert.equal(await r.text(), status === 200 ? "valid" : "invalid");
  }
});

test("request limits and method policy", async () => {
  const max = await server.fetch("/size", { method: "POST", body: new Uint8Array(65536) });
  assert.equal(await max.text(), "65536");
  const big = await server.fetch("/size", { method: "POST", body: new Uint8Array(65537) });
  assert.equal(big.status, 413);
  assert.equal((await server.fetch("/" + "x".repeat(8192))).status, 414);
  const headers = { "X-Large": "x".repeat(32768) };
  assert.equal((await server.fetch("/health", { headers })).status, 431);
  assert.equal((await server.fetch("/health", { method: "PATCH" })).status, 405);
  assert.equal((await server.fetch("/health", { method: "DELETE" })).status, 404);
});

test("concurrent requests retain separate inputs and responses", async () => {
  await Promise.all(Array.from({ length: 40 }, async (_, i) => {
    const value = "id" + i + "x".repeat(i * 40);
    const r = await fetch(new URL("/api/" + value, origin));
    const size = await fetch(new URL("/size", origin), { method: "POST", body: new Uint8Array(i * 1200) });
    assert.equal(await size.text(), String(i * 1200));
    assert.deepEqual(await r.json(), { id: value });
  }));
});
