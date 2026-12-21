import assert from "node:assert/strict";
import { test } from "node:test";
import grayscale from "../bench/bytes/grayscale.js";
import words from "../bench/bytes/words.js";

function post(app, body) {
  return app.request("https://example.org/", { method: "POST", body });
}

test("Hono byte controls match Worker limits, ASCII separators, and RGBA rounding", async () => {
  for (const [app, capacity] of [[words, 32728], [grayscale, 65496]]) {
    assert.equal((await post(app, new Uint8Array(capacity))).status, 200);
    assert.equal((await post(app, new Uint8Array(capacity + 1))).status, 413);
  }
  const text = Uint8Array.of(0, 9, 65, 10, 66, 11, 67, 12, 68, 13, 69, 32, 255);
  assert.deepEqual(await (await post(words, text)).json(), { lines: 1, words: 7, bytes: text.length });
  assert.equal((await post(grayscale, Uint8Array.of(0, 1, 2))).status, 400);
  const reply = await post(grayscale, Uint8Array.of(255, 0, 0, 11, 0, 255, 0, 12, 0, 0, 255, 13));
  assert.deepEqual([...new Uint8Array(await reply.arrayBuffer())],
    [77, 77, 77, 11, 149, 149, 149, 12, 29, 29, 29, 13]);
});
