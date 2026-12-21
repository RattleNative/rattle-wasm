import assert from "node:assert/strict";
import { test } from "node:test";
import { createTestHarness } from "wrangler";

async function serve(t, name, method) {
  const configPath = `./examples/${name}/wrangler.jsonc`;
  const server = createTestHarness({ workers: [{ configPath }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const wrong = await fetch(url, { method: method === "POST" ? "GET" : "POST" });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("Allow"), method);
  return (path = "/", body) => fetch(new URL(path, url), { method, body, duplex: "half" });
}

test("pagination Worker returns unsigned counts and rejects ambiguous parameters", async t => {
  const get = await serve(t, "pagination", "GET");
  for (const [query, expected] of [
    ["total=53&size=20&page=3", { pages: 3, offset: 40, count: 13 }],
    ["total=53&size=20&page=4", { pages: 3, offset: 53, count: 0 }],
    ["total=0&size=10&page=1", { pages: 0, offset: 0, count: 0 }],
    ["total=4294967295&size=1&page=4294967295", { pages: 4294967295, offset: 4294967294, count: 1 }],
  ]) {
    const response = await get("/?" + query);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), expected);
  }
  for (const query of [
    "", "total=1&size=0&page=1", "total=1&size=1&page=0", "total=1&size=1&page=1&page=2",
    "total=4294967296&size=1&page=1", "total=-1&size=2&page=1", "total=5&size=1.5&page=1",
  ]) {
    assert.equal((await get("/?" + query)).status, 400, query);
  }
});

test("words Worker counts bytes, LF delimiters, and runs across fragmented requests", async t => {
  const post = await serve(t, "words", "POST");
  const text = "hello\t雪😀\r\n  last";
  const cases = [
    ["", { lines: 0, words: 0, bytes: 0 }],
    [text, { lines: 1, words: 3, bytes: Buffer.byteLength(text) }],
    ["a\vb\fc\rd\ne\tf g", { lines: 1, words: 7, bytes: 13 }],
    [Uint8Array.of(0, 255, 32, 1), { lines: 0, words: 2, bytes: 4 }],
    ["a".repeat(32728), { lines: 0, words: 1, bytes: 32728 }],
  ];
  assert.equal((await post("/", "x".repeat(32729))).status, 413);
  await Promise.all(cases.map(async ([body, expected]) => {
    const res = await post("/", body);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), expected);
  }));
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of ["aa b", "b\r", "\nc"]) controller.enqueue(Buffer.from(chunk));
      controller.close();
    },
  });
  const response = await post("/", stream);
  assert.deepEqual(await response.json(), { lines: 1, words: 3, bytes: 8 });
});

test("grayscale Worker preserves alpha, rejects partial pixels, and snapshots concurrent responses", async t => {
  const post = await serve(t, "grayscale", "POST");
  assert.equal((await post("/", Uint8Array.of(1, 2, 3))).status, 400);
  assert.equal((await post("/", new Uint8Array(65497))).status, 413);
  const input = Uint8Array.of(255, 0, 0, 11, 0, 255, 0, 12, 0, 0, 255, 13);
  const rgb = await post("/", input);
  assert.equal(rgb.headers.get("content-type"), "application/octet-stream");
  assert.deepEqual([...new Uint8Array(await rgb.arrayBuffer())], [77, 77, 77, 11, 149, 149, 149, 12, 29, 29, 29, 13]);
  const inputs = Array.from({ length: 12 }, (_, i) => Buffer.alloc(i === 11 ? 65496 : 4 * i, i * 23));
  const pending = await Promise.all(inputs.map(bytes => post("/", bytes)));
  for (const [i, response] of pending.entries()) {
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), inputs[i]);
  }
});

test("workerd snapshots the exact grayscale view before the same instance runs again", async t => {
  const server = createTestHarness({ workers: [{ configPath: "./test/grayscale-snapshot.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  for (const length of [0, 4, 16384, 65496]) {
    const body = Buffer.alloc(length, Uint8Array.of(255, 0, 0, 11));
    const response = await fetch(url, { method: "POST", body });
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.alloc(length, Uint8Array.of(77, 77, 77, 11)));
  }
});
