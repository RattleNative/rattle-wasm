import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createTestHarness } from "wrangler";
import { wordStreamWorker } from "../examples/words/stream.js";
import hono from "../bench/bytes/words-stream.js";

const worker = wordStreamWorker(new WebAssembly.Module(readFileSync("build/words.wasm")));

function expected(input) {
  const text = input.toString("latin1");
  return { lines: text.split("\n").length - 1, words: text.match(/[^\x09-\x0d ]+/g)?.length ?? 0, bytes: input.length };
}

test("word streams preserve runs across empty chunks, multibyte splits, and full Wasm windows", async () => {
  const wrong = await worker.fetch({ method: "GET" });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("Allow"), "POST");
  const capacity = 32728;
  const runs = Buffer.concat([Buffer.alloc(capacity * 2 + 1, 65), Buffer.from("\n雪\t\r a\fb\v")]);
  for (const bytes of [Buffer.alloc(0), runs, Buffer.alloc(2 * capacity, 10), Buffer.from([0, 32, 255, 10, 13])]) {
    for (const split of [0, 1, capacity - 1, capacity, capacity + 1, bytes.length - 8, bytes.length]) {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, split));
          controller.enqueue(Buffer.alloc(0));
          controller.enqueue(bytes.subarray(split));
          controller.close();
        },
      });
      const response = await worker.fetch({ method: "POST", body });
      assert.deepEqual(await response.json(), expected(bytes));
    }
  }
  assert.deepEqual(await (await worker.fetch({ method: "POST", body: null })).json(), expected(Buffer.alloc(0)));
});

test("concurrent workerd and Hono uploads count complete streams beyond one page", async t => {
  const server = createTestHarness({ workers: [{ configPath: "./examples/words/wrangler.stream.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  await Promise.all([Buffer.alloc(0), Buffer.alloc(1048576, 65), Buffer.from("雪\r\nlast\t".repeat(14000)),
    Buffer.from(Array.from({ length: 65537 }, (_, i) => i & 255))].map(async bytes => {
    const reply = await fetch(url, { method: "POST", body: bytes });
    const control = await hono.request("/", { method: "POST", body: bytes });
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), expected(bytes));
    assert.deepEqual(await control.json(), expected(bytes));
  }));
});

test("byte readers keep word boundaries through short reads and release the lock on errors", async () => {
  for (const atLeast of [true, false]) {
    let calls = 0;
    let released = false;
    const reader = {
      async read(block) {
        assert.equal(block.length, calls < 2 ? 32728 : 32725);
        if (calls++ === 0) return { value: block.fill(65), done: false };
        if (calls === 2) return { value: block.subarray(0, 3).fill(66), done: false };
        return { done: true };
      },
      releaseLock() { released = true; },
    };
    if (atLeast) reader.readAtLeast = (length, block) => reader.read(block);
    const body = { getReader: () => reader };
    const reply = await worker.fetch({ method: "POST", body });
    assert.deepEqual(await reply.json(), { lines: 0, words: 1, bytes: 32731 });
    assert.equal(calls, atLeast ? 2 : 3);
    assert.ok(released);
    released = false;
    reader.read = async () => { throw new Error("Interrupted upload"); };
    await assert.rejects(worker.fetch({ method: "POST", body }), /Interrupted/);
    assert.ok(released);
  }
});
