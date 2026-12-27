import assert from "node:assert/strict";
import { test } from "node:test";
import { transferReader } from "./transfer-reader.js";
import { AdaptiveReads, readWindows } from "../worker/windows.js";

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

test("batched BYOB reads preserve every suffix and drain short final reads", async () => {
  for (const size of [1, 7, 32]) {
    for (const step of [1, size, Math.ceil(size / 2)]) {
      for (let length = 0; length <= size * 9; length++) {
        const input = Buffer.from(Array.from({ length }, (_, i) => i));
        const body = transferReader(input);
        const result = [];
        const tail = await readWindows(body, size, block => {
          assert.equal(block.length, size);
          result.push(...block.subarray(0, step));
          return step;
        }, { windowsPerRead: 4 });
        assert.ok(tail.length < size);
        assert.equal(body.released, true);
        assert.equal(body.canceled, false);
        assert.deepEqual(Buffer.from([...result, ...tail]), input);
        if (step === size) assert.equal(body.reads.length, Math.floor(length / (4 * size)) + 1);
      }
    }
  }
});

test("batched reads validate configuration, recover from small hints and cancel on a later window", async () => {
  for (const windowsPerRead of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(readWindows(null, 8, () => 1, { windowsPerRead }), /windows per read/);
  }
  for (const lengthHint of [undefined, 1, 10, 100]) {
    const body = transferReader(Buffer.alloc(23, 42));
    let calls = 0;
    const tail = await readWindows(body, 8, () => ++calls === 2 ? 0 : 8, { lengthHint, windowsPerRead: 4 });
    assert.equal(tail, null);
    assert.equal(calls, 2);
    assert.equal(body.canceled, true);
    assert.equal(body.released, true);
  }
});

test("adaptive reads release the budget on errors and keep ordinary streams bounded", async () => {
  const widths = [];
  const policy = new AdaptiveReads((_, width) => widths.push(width));
  const options = { windowsPerRead: policy, lengthHint: 64 };
  for (let i = 0; i < 3; i++) {
    const broken = transferReader(Buffer.alloc(64));
    broken.readAtLeast = async () => { throw new Error("read failure"); };
    await assert.rejects(readWindows(broken, 8, () => 8, options), /read failure/);
    assert.equal(broken.released, true);
    const input = transferReader(Buffer.alloc(64));
    await assert.rejects(readWindows(input, 8, () => 9, options), /consumed length/);
    assert.equal(input.released, true);
  }
  const stream = new Blob([Buffer.alloc(16)]).stream();
  const tail = await readWindows(stream, 8, block => block.length, options);
  assert.equal(tail.length, 0);
  assert.deepEqual(widths, [2, 2, 2, 2, 2, 2, 1]);
});

test("a terminal BYOB suffix can stay at its original offset after partial drains", async () => {
  for (const length of [0, 1, 7, 8, 12, 31, 32, 33, 65, 100]) {
    const bytes = Buffer.from(Array.from({ length }, (_, i) => i));
    for (const step of [4, 8]) {
      const body = transferReader(bytes);
      const chunks = [];
      const tail = await readWindows(body, 8, block => {
        chunks.push(Buffer.from(block.subarray(0, step)));
        return step;
      }, { windowsPerRead: 4, finalView: true });
      if (length === 12) assert.equal(tail.byteOffset, 8);
      assert.deepEqual(Buffer.concat([...chunks, tail]), bytes);
      assert.ok(body.released && !body.canceled);
    }
  }
  const body = transferReader(Buffer.alloc(17));
  const tail = await readWindows(body, 8, () => 0, { windowsPerRead: 4, finalView: true });
  assert.equal(tail, null);
  assert.ok(body.canceled && body.released);
});
