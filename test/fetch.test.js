import { test } from "node:test";
import assert from "node:assert/strict";
import { createWorker } from "../worker/fetch.js";

const root = "https://example.org";
const encode = text => new TextEncoder().encode(text);

function reply(memory, status, text) {
  const fields = encode("x-first\0a\0x-second\0b\0");
  const data = encode(text);
  const meta = new DataView(memory.buffer, 128);
  meta.setUint32(0, status, true);
  meta.setUint32(4, fields.length, true);
  meta.setUint32(8, data.length, true);
  new Uint8Array(memory.buffer, 140).set(fields);
  new Uint8Array(memory.buffer, 140 + fields.length).set(data);
  return 128;
}

test("Fetch reacquires moved inputs and grown memory and copies response bytes", async () => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const inputs = [];
  let ptr, size;
  const worker = createWorker(() => ({
    memory,
    prepare(length) {
      if (inputs.length === 2) memory.grow(1);
      ptr = inputs.length === 0 ? 1024 : 2048;
      size = length;
      return ptr;
    },
    dispatch(method, path, query, fields) {
      const bytes = new Uint8Array(memory.buffer, ptr, size).slice();
      inputs.push({ method, path, query, fields, bytes });
      if (inputs.length === 3) memory.grow(1);
      return reply(memory, 200, "reply" + inputs.length);
    },
  }));
  const pending = [];
  const header = "x-name: café\r\n\r\n";
  const bytes = Uint8Array.of(0, 255, 1);
  for (let i = 0; i < 5; i++) {
    pending.push(await worker.fetch(new Request(root + "/a%2Fb?q=" + i, {
      method: "POST", headers: { "x-name": "café" }, body: bytes,
    })));
    assert.deepEqual(inputs[i], {
      method: 1, path: 6, query: 3, fields: encode(header).length,
      bytes: Uint8Array.of(...encode("/a%2Fbq=" + i + header), ...bytes),
    });
  }
  for (const [i, response] of pending.entries()) {
    assert.equal(response.headers.get("x-second"), "b");
    assert.equal(await response.text(), "reply" + (i + 1));
  }
});

test("Fetch applies byte limits before preparing shared memory", async () => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  let calls = 0;
  const worker = createWorker(() => ({
    memory,
    prepare() { calls++; return 1024; },
    dispatch() { return reply(memory, 204, ""); },
  }));
  const get = (path, init) => worker.fetch(new Request(root + path, init));
  assert.equal((await get("/", { method: "PATCH" })).status, 405);
  assert.equal((await get("/?" + "a".repeat(8192))).status, 414);
  assert.equal((await get("/", { headers: { x: "é".repeat(16381) } })).status, 431);
  assert.equal((await get("/", { method: "POST", body: new Uint8Array(65537) })).status, 413);
  assert.equal(calls, 0);
  const ok = await get("/?" + "a".repeat(8191));
  assert.equal(ok.status, 204);
  assert.equal(ok.body, null);
  assert.equal(calls, 1);
});

test("Fetch discards a trapped application and its cached views", async t => {
  let instances = 0;
  const log = t.mock.method(console, "error", () => {});
  const worker = createWorker(() => {
    const memory = new WebAssembly.Memory({ initial: 1 });
    instances++;
    return {
      memory,
      prepare() { return 1024; },
      dispatch() {
        if (instances === 1) throw new WebAssembly.RuntimeError("failed");
        return reply(memory, 200, "ready");
      },
    };
  });
  assert.equal((await worker.fetch(new Request(root))).status, 500);
  assert.equal(log.mock.callCount(), 1);
  assert.equal(await (await worker.fetch(new Request(root))).text(), "ready");
  assert.equal(instances, 2);
});
