import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bindByteExports } from "../examples/bytes.js";
import { routes } from "../examples/fused/http.js";
import { directRoutes, imageHandler, transportWorker } from "../bench/transport.js";
import { probe } from "../bench/transport-probe.js";
import { selectInputs } from "../bench/staging/stats.js";
import { summarize } from "../bench/bytes/rgba.js";
import { transferReader } from "./transfer-reader.js";

const module = new WebAssembly.Module(readFileSync("build/fused-hybrid.wasm"));
const fixtures = selectInputs(["--runtime"]);
const modes = ["byob", "default", "chunks", "aligned", "buffer"];

function request(path, body) {
  return new Request("https://example.org" + path + "?sample=1", { method: "POST", body });
}

test("literal Fetch and Hono route the same benchmark requests with a shared page", async () => {
  for (const dispatch of [routes, directRoutes]) {
    for (const mode of modes) {
      const app = transportWorker(module, dispatch, mode);
      const replies = await Promise.all(fixtures.map(f => app.fetch(request(f.path, f.body))));
      for (const [i, reply] of replies.entries()) {
        assert.equal(reply.status, fixtures[i].status);
        assert.equal(await reply.text(), fixtures[i].expected);
      }
      assert.equal((await app.fetch(request("/rgba", new Uint8Array(32729)))).status, 400);
      assert.equal((await app.fetch(request("/rgba/", ""))).status, 404);
      assert.equal((await app.fetch(new Request("https://example.org/rgba"))).status, 404);
      assert.deepEqual(await (await app.fetch(request("/rgba", null))).json(), summarize(new Uint8Array()));
    }
  }
  assert.throws(() => transportWorker(module, routes, "invalid"), /Unknown/);
});

test("streamed pixels retain at most one split pixel and reject partial tails", async () => {
  const bytes = Uint8Array.from({ length: 65540 }, (_, i) => (i * 29 + 41) & 255);
  const kernel = bindByteExports(new WebAssembly.Instance(module).exports)("akashi::rgba::summary");
  for (const mode of ["aligned", "chunks"]) {
    const image = imageHandler(kernel, mode);
    for (const cut of [0, 1, 2, 3, 4, 32727, 32728, 32729]) {
      for (const extra of [0, 1, 2, 3]) {
        const body = new ReadableStream({
          start(controller) {
            controller.enqueue(bytes.subarray(0, cut));
            for (let j = 0; j < 4; j++) controller.enqueue(bytes.subarray(cut + j, cut + j + 1));
            controller.enqueue(bytes.subarray(cut + 4, bytes.length - extra));
            controller.close();
          },
        });
        const reply = await image.fetch({ body, headers: new Headers() });
        assert.equal(reply.status, extra ? 400 : 200);
        if (!extra) assert.deepEqual(await reply.json(), summarize(bytes));
        assert.equal(body.locked, false);
      }
    }
    const body = new ReadableStream({ start(c) { c.error(new Error("upload failed")); } });
    await assert.rejects(image.fetch({ body, headers: new Headers() }), /upload failed/);
    assert.equal(body.locked, false);
  }
});

test("aligned reads tolerate inaccurate hints and bound every synchronous call", async () => {
  const kernel = bindByteExports(new WebAssembly.Instance(module).exports)("akashi::rgba::summary");
  for (const size of [0, 4, 16384, 131072, 131076, 1048576]) {
    for (const hint of [1, size, size + 100, -1, "invalid"]) {
      const bytes = Buffer.alloc(size, 255);
      const body = transferReader(bytes);
      const sizes = [];
      const handler = imageHandler({ capacity: kernel.capacity, run(input) {
        sizes.push(input.length);
        return kernel.run(input);
      } }, "aligned");
      const reply = await handler.fetch({ body, headers: new Headers({ "Content-Length": String(hint) }) });
      assert.deepEqual(await reply.json(), summarize(bytes));
      assert.equal(body.released, true);
      assert.ok(body.reads.every(n => n <= 131076));
      assert.ok(sizes.every(n => n > 0 && n % 4 === 0 && n <= kernel.capacity));
      assert.equal(sizes.reduce((a, b) => a + b, 0), size);
      if (size === 1048576 && hint === size) {
        assert.equal(body.reads.length, 8);
        assert.equal(sizes.length, 40);
      }
    }
  }
});

test("read probes count bytes and validate responses outside the timed path", async () => {
  const worker = probe(module);
  const body = Buffer.alloc(65536, 255);
  const observed = await worker.fetch({
    url: "https://example.org/aligned", method: "POST", headers: new Headers(), body: transferReader(body),
  });
  assert.deepEqual(await observed.json(), { reads: 1, calls: 3, copied: body.length, result: summarize(body) });
  for (const mode of modes) {
    const response = await worker.fetch(request("/" + mode, body));
    const measured = await response.json();
    assert.equal(measured.copied, body.length);
    assert.equal(measured.calls, 3);
    assert.ok(measured.reads > 0);
    assert.deepEqual(measured.result, summarize(body));
  }
});
