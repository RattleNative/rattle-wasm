import assert from "node:assert/strict";
import { test } from "node:test";
import { readWindows } from "../worker/windows.js";

test("stream windows preserve suffixes through transfer, growth, and ordinary reads", async () => {
  const input = Uint8Array.from({ length: 133 }, (_, i) => i);
  for (const byob of [true, false]) {
    for (const lengthHint of [undefined, 1, 65, 300]) {
      const stream = new Blob([input]).stream();
      const result = [];
      const tail = await readWindows(stream, 17, block => {
        assert.equal(block.length, 17);
        result.push(...block.subarray(0, 13));
        return 13;
      }, { byob, lengthHint });
      assert.deepEqual(Uint8Array.from([...result, ...tail]), input);
      assert.equal(stream.locked, false);
    }
  }
});

test("invalid windows and consumer lengths cannot stall the reader", async () => {
  await assert.rejects(readWindows(null, 0, () => 1), /window size/);
  for (const n of [NaN, 0.5, -1, 9, undefined]) {
    const stream = new Blob([new Uint8Array(10)]).stream();
    await assert.rejects(readWindows(stream, 8, () => n), /consumed length/);
    assert.equal(stream.locked, false);
  }
});

test("empty EOF after a transferred BYOB buffer never emits a spurious block", async () => {
  const body = { getReader: () => ({
    readAtLeast(n, target) {
      target.buffer.transfer();
      return { done: true };
    },
    releaseLock() {},
  }) };
  const tail = await readWindows(body, 32, () => assert.fail("Unexpected full block"));
  assert.equal(tail.length, 0);
});
