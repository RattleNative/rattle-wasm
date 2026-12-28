import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { groupWindow } from "../examples/groups/http.js";
import { sharedWorker } from "../bench/groups/shared.js";
import { schedule, sharedInputs } from "../bench/groups/shared-inputs.js";
import { blockGaps, effects, median, validateShared } from "../bench/groups/shared-stats.js";
import { measureShared } from "../bench/staging/shared.js";
import { selectedVariants, variants } from "../bench/staging/variants.js";
import { gate } from "../bench/staging/gate.js";
import { transferReader } from "./transfer-reader.js";

const module = new WebAssembly.Module(readFileSync("build/groups-shared.wasm"));
const inputs = sharedInputs();

test("shared assignments balance each lane, quartet and burst", () => {
  assert.deepEqual(selectedVariants(["--group-shared"]), ["shared"]);
  assert.deepEqual(variants({ shared: "local" }), ["shared"]);
  assert.throws(() => variants({ shared: "local", generated: "local" }));
  for (const params of [[3, 1], [4, 0], [8, 4]]) assert.throws(() => schedule(...params));
  for (const clients of [4, 8]) {
    for (const draw of [() => 0, n => n - 1, undefined]) {
      const plan = schedule(clients, 3, draw);
      assert.equal(plan.length, 52);
      for (const { cells, round } of plan) {
        assert.ok(cells.every(c => inputs[c].warm === (round < 0)));
        for (let start = 0; start < clients; start += 4) {
          const codes = cells.slice(start, start + 4).sort((a, b) => a - b);
          assert.deepEqual(codes, [0, 1, 2, 3].map(n => n + (cells[0] & ~3)));
        }
      }
      for (let offset = 4; offset < plan.length; offset += 4) {
        const block = plan.slice(offset, offset + 4);
        for (let lane = 0; lane < clients; lane++) {
          assert.equal(new Set(block.map(b => b.cells[lane])).size, 4);
        }
      }
    }
  }
});

test("all 32 response lengths are unique and reordering preserves values and LF offsets", () => {
  assert.equal(new Set(inputs.map(i => i.expected.length)).size, 32);
  const rows = [inputs[0], inputs[8]].map(i => i.body.toString().trimEnd().split("\n"));
  assert.deepEqual(rows[0].map(JSON.parse), rows[1].map(JSON.parse));
  assert.deepEqual(rows[0].map(r => r.length), rows[1].map(r => r.length));
  assert.notDeepEqual(rows[0], rows[1]);
});

test("the diagnostic bridge reads the supplied slice and returns its endpoint checksum", () => {
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base.value;
  const memory = api.memory.buffer;
  assert.equal(memory.byteLength, 65536);
  const view = new Uint32Array(memory, base + 544, 4);
  const input = new Uint8Array(memory, base + 576, groupWindow);
  for (const length of [0, 1, 14, groupWindow]) {
    input.fill(41);
    if (length) input[length - 1] = 72;
    view.set([input.byteOffset, 0, length, 0]);
    api["akashi::touch::touch"](base, base + 544);
    assert.equal(Number(new BigUint64Array(memory, base, 1)[0]), length ? length + input[0] + 72 : 0);
  }
});

function upload(path, headers, bytes) {
  const req = new Request("http://localhost" + path, { method: "POST", headers });
  Object.defineProperty(req, "body", { value: transferReader(bytes) });
  return req;
}

test("shared Worker rejects invalid cells and recovers after a late framing error", async () => {
  const app = sharedWorker(module);
  for (const key of ["", "1", "32", "xx", "100"]) {
    assert.equal((await app.fetch(upload("/events?cell=" + key, {}, Buffer.alloc(1)))).status, 404);
  }
  const invalid = Buffer.concat([inputs[0].body, Buffer.alloc(groupWindow, 32)]);
  assert.equal((await app.fetch(upload("/events?cell=07", {}, invalid))).status, 413);
  assert.equal(await (await app.fetch(upload("/events?cell=07", {}, inputs[7].body))).text(), inputs[7].expected);
});

test("one origin handles interleaved reductions and detects incorrect response labels", async t => {
  const worker = gate(sharedWorker(module));
  let remaining = 0;
  const sockets = new Set();
  const server = createServer(async (req, res) => {
    sockets.add(req.socket);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const response = await worker.fetch(upload(req.url, req.headers, Buffer.concat(chunks)), { STAGE_KEY: "local" });
    if (remaining && --remaining === 0) response.headers.delete("X-Stage-Cell");
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const target = { shared: "http://127.0.0.1:" + server.address().port };
  const trial = () => measureShared(target, "local", { clients: 4, rounds: 1 });
  const { samples } = await trial();
  assert.equal(samples.length, 80);
  assert.equal(sockets.size, 4);
  assert.equal(samples.filter(s => s.first).length, 1);
  assert.ok(samples.every((s, i) => s.reused === (i >= 4) && s.windows === 26));
  remaining = 4;
  await assert.rejects(trial, /Invalid shared response/);
});

test("paired contrasts remove fixed socket offsets and retain treatment interactions", () => {
  assert.deepEqual(blockGaps([-12, 7, -2, -1, 11, 1, -9, 1]), [-2, 1]);
  assert.throws(() => blockGaps([1, 2, 3]));
  assert.equal(median([4, -4, 7, 2]), 3);
  assert.deepEqual(effects([100, 110, 150, 160]), [10, 50, 0]);
  assert.deepEqual(effects([100, 110, 150, 164]), [12, 52, 4]);
});

test("shared report rejects unbalanced runs, missing outcomes and inconsistent clocks", () => {
  const samples = schedule(4, 3).flatMap(({ round, cells }, i) => cells.map((cell, lane) => ({
    index: i * 4 + lane, round, cell, lane, windows: 26, ok: true, status: 200,
    outcome: "ok", variant: "shared", spare: "hit", readyMs: 0, sentMs: 1,
    headersMs: 2, ms: 3, cpu: 1, wall: 1,
  })));
  const run = { samples, rounds: 3, clients: 4 };
  assert.equal(validateShared(run).length, 48);
  for (const change of [{ cell: samples[17].cell }, { windows: 25 }, { outcome: null }, { sentMs: 3 }]) {
    assert.throws(() => validateShared({ ...run, samples: samples.with(16, { ...samples[16], ...change }) }));
  }
  const broken = samples.slice();
  [broken[16].cell, broken[17].cell] = [broken[17].cell, broken[16].cell];
  assert.throws(() => validateShared({ ...run, samples: broken }));
});
