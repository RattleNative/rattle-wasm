import { test } from "node:test";
import assert from "node:assert/strict";
import { readBody } from "../worker/body.js";

function request(...chunks) {
  return { body: new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    }
  }) };
}

test("empty, single and fragmented body buffers", async () => {
  assert.equal((await readBody({ body: null })).length, 0);
  assert.equal((await readBody(request())).length, 0);
  const bytes = Uint8Array.of(1, 2, 3);
  assert.equal((await readBody(request(bytes))).buffer, bytes.buffer);
  const parts = [bytes, new Uint8Array(), Uint8Array.of(4), Uint8Array.of(5, 6)];
  assert.deepEqual(await readBody(request(...parts)), Uint8Array.of(1, 2, 3, 4, 5, 6));
});

test("chunked bodies enforce the limit without a Content-Length", async () => {
  const chunk = new Uint8Array(32768);
  assert.equal((await readBody(request(chunk, chunk))).length, 65536);
  assert.equal(await readBody(request(chunk, chunk, Uint8Array.of(1))), null);
});

test("a Worker can cap fragmented input at its Wasm buffer capacity", async () => {
  const chunk = Uint8Array.of(1, 2);
  assert.deepEqual(await readBody(request(chunk, chunk), 4), Uint8Array.of(1, 2, 1, 2));
  assert.equal(await readBody(request(chunk, chunk), 3), null);
  assert.equal(await readBody(request(chunk), 1), null);
});
