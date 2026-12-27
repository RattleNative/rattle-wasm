import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { adaptiveGroupReader, groupWindow } from "../examples/groups/http.js";
import { adaptiveWasm } from "../bench/groups/runtime.js";
import { runtimeInputs } from "../bench/groups/runtime-inputs.js";
import { transferReader } from "./transfer-reader.js";

const module = new WebAssembly.Module(readFileSync("build/groups-lookahead.wasm"));
const inputs = runtimeInputs().map(f => f.wasm);
const capacity = 4 * groupWindow;

function request(input, body = transferReader(input.body), hint = input.body.length) {
  const req = new Request("https://example.org" + input.path, {
    method: "POST", headers: { "Content-Length": String(hint) },
  });
  Object.defineProperty(req, "body", { value: body });
  return req;
}

async function burst(worker, count) {
  const requests = Array.from({ length: count }, (_, i) => request(inputs[i % inputs.length]));
  const responses = await Promise.all(requests.map(req => worker.fetch(req)));
  const states = [];
  for (const [i, res] of responses.entries()) {
    const input = inputs[i % inputs.length];
    const state = res.headers.get("X-Stage-Spare");
    assert.equal(await res.text(), input.expected);
    assert.deepEqual(requests[i].body.reads, [state === "sized" ? input.body.length + 1 : capacity]);
    states.push(state);
  }
  return states;
}

test("the budget counts in-flight buffers and rounds down to whole slots", async () => {
  for (const maxBytes of [NaN, Infinity, 0, -1, capacity - 1, capacity + 0.5]) {
    assert.throws(() => adaptiveGroupReader({ maxBytes }), /budget/);
  }
  for (const n of [1, 2, 4, 8]) {
    const worker = adaptiveWasm(module, n);
    for (const state of ["miss", "hit"]) {
      assert.deepEqual(await burst(worker, 10), [...Array(n).fill(state), ...Array(10 - n).fill("sized")]);
    }
  }

  const states = [];
  const read = adaptiveGroupReader({ maxBytes: capacity * 3 - 1,
    read: async (_, consume, spare, hint) => { states.push([!!spare, hint]); } });
  await Promise.all(Array.from({ length: 3 }, () => read(request(inputs[0]), () => {})));
  assert.deepEqual(states, [[true, null], [true, null], [false, inputs[0].body.length]]);
});

test("a serial interval releases excess idle buffers and a new burst rebuilds the pool", async () => {
  const worker = adaptiveWasm(module, 8);
  await burst(worker, 8);
  assert.deepEqual(await burst(worker, 8), Array(8).fill("hit"));
  for (let i = 0; i < 16; i++) assert.deepEqual(await burst(worker, 1), ["hit"]);
  assert.deepEqual(await burst(worker, 8), ["hit", ...Array(7).fill("miss")]);
  assert.deepEqual(await burst(worker, 8), Array(8).fill("hit"));
  const short = { ...inputs[0], body: Buffer.alloc(4) };
  for (let i = 0; i < 16; i++) {
    const response = await worker.fetch(request(short));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("X-Stage-Spare"), "sized");
  }
  assert.deepEqual(await burst(worker, 8), Array(8).fill("miss"));
});

test("ordinary group rows share cleared buffers even when completion order reverses", async () => {
  const hits = [];
  const read = adaptiveGroupReader({ maxBytes: capacity * 2, onTake: (_, hit) => hits.push(hit) });
  const gates = [Promise.withResolvers(), Promise.withResolvers()];
  const bodies = [65, 66].map(n => Buffer.from((String.fromCharCode(n).repeat(1023) + "\n").repeat(70)));
  const jobs = bodies.map((bytes, i) => {
    const stream = transferReader(bytes);
    const readAtLeast = stream.readAtLeast.bind(stream);
    stream.readAtLeast = async (...args) => {
      await gates[i].promise;
      return readAtLeast(...args);
    };
    const parts = [];
    return read(request({ body: bytes }, stream), part => parts.push(Buffer.from(part)))
      .then(() => assert.deepEqual(Buffer.concat(parts), bytes));
  });
  gates[1].resolve();
  await jobs[1];
  for (let i = 0; i < 32; i++) {
    const stream = transferReader(bodies[1]);
    const original = stream.readAtLeast.bind(stream);
    stream.readAtLeast = (n, view) => {
      assert.ok(view.every(b => b === 0));
      return original(n, view);
    };
    await read(request({ body: bodies[1] }, stream), () => {});
  }
  gates[0].resolve();
  await jobs[0];
  assert.deepEqual(hits, [false, false, ...Array(32).fill(true)]);
});

test("a failed transfer or invalid extension loses only its own backing buffer", async () => {
  const worker = adaptiveWasm(module, 4);
  await burst(worker, 4);
  const bad = { ...inputs[0], body: Buffer.concat([inputs[0].body, Buffer.from([0, 0, 0, 128])]) };
  assert.equal((await worker.fetch(request(bad))).status, 400);
  assert.deepEqual(await burst(worker, 4), ["miss", "hit", "hit", "hit"]);

  const read = adaptiveGroupReader({ maxBytes: capacity });
  const broken = transferReader(inputs[0].body);
  broken.readAtLeast = async (_, target) => {
    target.buffer.transfer();
    throw new Error("lost");
  };
  await assert.rejects(read(request(inputs[0], broken), () => {}), /lost/);
  assert.ok(broken.released);
  const body = Buffer.from("x\n".repeat(40000));
  const req = request({ body });
  assert.equal(await read(req, () => {}), true);
  assert.deepEqual(req.body.reads, [capacity]);
});

test("the pool trial sends only compact bodies to every Worker in a balanced order", async t => {
  const { once } = await import("node:events");
  const { createServer } = await import("node:http");
  const { measureUpload } = await import("../bench/staging/upload.js");
  const { selectInputs } = await import("../bench/staging/stats.js");
  const { selectedVariants, variants } = await import("../bench/staging/variants.js");
  const args = ["--group-pool"];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const bytes = Buffer.concat(chunks);
    const input = inputs.find(f => f.body.equals(bytes));
    assert.equal(new URL(req.url, "http://localhost").pathname, input.path);
    res.setHeader("X-Stage-First", "0");
    res.setHeader("X-Stage-Spare", "sized");
    res.end(input.expected);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const origin = "http://127.0.0.1:" + server.address().port;
  const endpoints = Object.fromEntries(selectedVariants(args).map(name => [name, origin]));
  assert.deepEqual(variants(endpoints), ["wasmbase", "wasmpool", "pool4", "pool8"]);
  const { samples, paced } = await measureUpload(endpoints, "test", { clients: 2, fixtures: selectInputs(args) });
  assert.equal(samples.length, 80);
  assert.equal(paced, false);
  for (const variant of variants(endpoints)) {
    for (const label of ["normal", "long"]) {
      const rows = samples.filter(s => s.variant === variant && s.label === label && !s.lane);
      assert.deepEqual(rows.map(s => s.position).sort(), [0, 1, 2, 3]);
    }
  }
});
