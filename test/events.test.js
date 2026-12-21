import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bindEvents, bodyLimit, keyLimit } from "../examples/events/binding.js";
import { aggregateStream } from "../examples/events/stream.js";

const module = new WebAssembly.Module(readFileSync("build/events.wasm"));
const events = bindEvents(module);

test("event exports share a compact page without imports or borrowed results", () => {
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.equal(new WebAssembly.Instance(module).exports.memory.buffer.byteLength, 65536);
  assert.equal(events.capacity, bodyLimit);
  assert.equal(bodyLimit, 32456);
  const key = "雪".repeat(85) + "x";
  const bytes = Buffer.from(JSON.stringify({ [key]: "first" }));
  const result = events.field(bytes, key);
  assert.deepEqual(events.field(bytes, key + "x"), { status: 400, body: null });
  events.aggregate(new Uint8Array(bodyLimit));
  assert.equal(Buffer.from(result.body).toString(), '"first"');
  assert.throws(() => events.aggregate(new Uint8Array(bodyLimit + 1)), RangeError);
  assert.equal(events.field(bytes, "😀".repeat(keyLimit / 4 + 1)).status, 400);
});

test("selection preserves raw spans, decoded keys, nesting, and first-match semantics", () => {
  for (let i = 0; i < 64; i++) {
    for (const [raw, key] of [
      ["", ""], ["target", "target"], ["雪", "雪"], ["\\u96ea", "雪"], ["\\u00e9", "é"],
      ["\\ud83d\\ude00", "😀"], ["\\u0076alue", "value"], ["A\\u0000B", "A\0B"],
      ['\\b\\f\\n\\r\\t\\/\\\\\\"', '\b\f\n\r\t/\\"'],
    ]) {
      for (const value of ['"a\\u0000b"', "1.00e+09", "18446744073709551616", "false", "null",
        '[ 1, {"nested":[true]} ]', '{"items": []}', "[" + "2,".repeat(80) + "0]"]) {
        const text = " ".repeat(i) + '{"other":{"' + raw + '":0},"' + raw + '" : \t' + value
          + '\r\n, "' + raw + '":1}';
        const selected = events.field(Buffer.from(text), key);
        assert.equal(selected.status, 200, text);
        assert.equal(Buffer.from(selected.body).toString(), value);
      }
    }
  }
  for (const [text, key, status] of [
    ['{"\\u0061":1}', "\\u0061", 404], ['{"\\u00e9":1}', "ê", 404],
    ['{"\\ud83d\\ude00":1}', "😁", 404], ['{"x":null,"bad":}', "x", 400],
    ['{"nested":{"x":1}}', "x", 404], ['[{"x":2}]', "x", 404], ["true", "x", 404],
    ['{"x":1,"bad":"\\ud800"}', "x", 400],
  ]) {
    assert.deepEqual(events.field(Buffer.from(text), key), { status, body: null });
  }
});

test("optimized and raw modules agree with native Akashi field selection", t => {
  const dir = mkdtempSync(join(tmpdir(), "rattle-events-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = join(dir, "events.wasm");
  execFileSync("bash", ["tools/json.sh", "--events-raw", out]);
  const raw = bindEvents(new WebAssembly.Module(readFileSync(out)));
  const lines = Buffer.from('\n{"ok":true,"value":9,"tag":"雪😀"}\r\n{bad}\n{"ok":true,"value":3}\nend');
  for (const kernel of [events, raw]) {
    for (let i = 0; i <= lines.length; i++) {
      const part = lines.subarray(0, i);
      const consumed = part.lastIndexOf(10) + 1;
      assert.equal(kernel.field(Buffer.from("{}"), "k".repeat(keyLimit)).status, 404);
      assert.deepEqual(kernel.prefix(part), { ...kernel.aggregate(part.subarray(0, consumed)), consumed });
    }
    // Shift the last delimiter across both mask widths and the scalar tail.
    for (let length = 1; length <= 193; length++) {
      const block = Buffer.alloc(length, 32);
      for (let index = 0; index < length; index++) {
        block[index] = 10;
        assert.deepEqual(kernel.prefix(block), {
          records: index + 1, matched: 0, sum: 0, consumed: index + 1,
        });
      }
    }
    const full = Buffer.alloc(kernel.capacity + 1, 10);
    assert.deepEqual(kernel.prefix(full), {
      records: full.length, matched: 0, sum: 0, consumed: full.length,
    });
    assert.throws(() => kernel.prefix(Buffer.alloc(full.length + 1)), RangeError);
  }
  const rows = [Buffer.from([123, 34, 255, 34, 58, 49, 125]), Buffer.from("null"), Buffer.from("[]")];
  for (let i = 0; i < 64; i++) {
    const prefix = '{"meta":"' + "x".repeat(i) + '","inner":{"ok":true,"value":7},';
    for (const value of ["0", "1", "4294967295", "4294967296", "9999999999", "10000000000",
      "-0", "-2", "1.0", "1e3", "01", "null", "false", "{}", '"42"', '["ok",2]']) {
      for (const body of [
        '"ok":true,"value":' + value, '"v\\u0061lue":' + value + ',"\\u006fk":true',
        '"value":' + value + ',"value":42,"ok":true', '"ok":false,"ok":true,"value":' + value,
        '"ok":true,"value":' + value + ',"bad":', '"ok":true,"other":' + value,
      ]) rows.push(Buffer.from(prefix + body + "}"));
    }
  }
  // Exercise both sides of the short ASCII string cutoff against native Akashi.
  for (const size of [0, 1, 30, 31, 32, 33, 64]) {
    const text = "x".repeat(size);
    for (const space of ["", " ", "\t", "\r "]) {
      for (const value of ["0", "01", "-0", "1.0", "4294967295", "4294967296", '"42"']) {
        for (const body of [
          `"ok":${space}true,"value":${space}${value},"${text}":0`,
          `"value":${value},"key":"${text}","ok":true`,
          `"ok":true,"value":${value},"ok":false,"value":42`,
          `"ok":true,"value":${value},"key":"${text}","ignored":00`,
          `"ok":false,"ok":true,"value":${value}`,
        ]) rows.push(Buffer.from(space + "{" + space + body + "}" + space));
      }
    }
  }
  const input = Buffer.concat(rows.flatMap(row => {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(row.length);
    return [length, row];
  }));
  const answers = execFileSync("build/native/oracle", ["events"], { input, encoding: "utf8" }).trim().split("\n");
  assert.equal(answers.length, rows.length);
  t.diagnostic("Native event inputs: " + rows.length);
  for (const [i, row] of rows.entries()) {
    const [status, ok, token] = answers[i].split(" ");
    const matched = ok === "true" && /^\d+$/.test(token) && Number(token) <= 4294967295;
    for (const kernel of [events, raw]) {
      const result = kernel.field(row, "value");
      assert.equal(result.status, Number(status), row.toString());
      if (token !== "-") assert.equal(Buffer.from(result.body).toString(), token);
      assert.deepEqual(kernel.aggregate(row), {
        records: 1, matched: Number(matched), sum: matched ? Number(token) : 0,
      }, row.toString());
    }
  }
});

test("event totals cross 32 bits and skip invalid rows without losing adjacent results", () => {
  const good = '{"ok":true,"value":4294967295}';
  const row = good + "\r\n";
  const count = Math.floor(bodyLimit / row.length);
  for (const [source, records, matched, sum] of [
    ["", 0, 0, 0], ["\n", 1, 0, 0], [row.repeat(count), count, count, 4294967295 * count],
    [row + "\n" + good + "x\n" + good, 4, 2, 8589934590],
    ['{"ok":true,"value":0}\n{"value":22,"ok":true}', 2, 2, 22],
  ]) assert.deepEqual(events.aggregate(Buffer.from(source)), { records, matched, sum });
  const corrupt = Buffer.concat([Buffer.from(row + good.slice(0, -1) + ',"x":"'), Buffer.from([255]), Buffer.from('"}\n' + good)]);
  assert.deepEqual(events.aggregate(corrupt), { records: 3, matched: 2, sum: 8589934590 });
});

test("event Fetch policy enforces method, path, body, and key limits", async () => {
  const { createWorker } = await import("../examples/events/fetch.js");
  const worker = createWorker(events);
  const post = (path, body) => worker.fetch(new Request("https://example.org" + path, { method: "POST", body }));
  const denied = await worker.fetch(new Request("https://example.org/events"));
  assert.equal(denied.status, 405);
  assert.equal(denied.headers.get("Allow"), "POST");
  assert.equal((await post("/unknown", "")).status, 404);
  assert.equal((await post("/field", "{}")).status, 400);
  assert.equal((await post("/field?key=x", "[]")).status, 404);
  assert.equal((await post("/field?key=x", '{"x":1}junk')).status, 400);
  assert.equal((await post("/field?key=" + "a".repeat(keyLimit + 1), "{}")).status, 400);
  assert.equal((await post("/events", " ".repeat(bodyLimit + 1))).status, 413);
  assert.equal((await post("/field?key=x", " ".repeat(bodyLimit + 1))).status, 413);
  const selected = await post("/field?key=", '{"": null}');
  assert.equal(selected.headers.get("Content-Type"), "application/json");
  assert.equal(await selected.text(), "null");
  const summary = await post("/events", '{"ok":true,"value":3}');
  assert.deepEqual(await summary.json(), { records: 1, matched: 1, sum: 3 });
});

test("event streams respect byte limits across arbitrary UTF-8 and CRLF splits", async () => {
  assert.deepEqual(await (await aggregateStream(null, events)).json(), { records: 0, matched: 0, sum: 0 });
  const line = Buffer.from('{"tag":"😀雪","ok":true,"value":17}\r\n');
  const middle = Buffer.concat([line, Buffer.from([255, 10, 10]), line]);
  for (let split = 0; split <= middle.length; split++) {
    const chunks = [
      Buffer.alloc(bodyLimit - split, 32), Buffer.from("\n"),
      middle.subarray(0, split), middle.subarray(split), line.subarray(0, -2),
    ];
    const stream = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    });
    const response = await aggregateStream(stream, events);
    assert.equal(response.headers.get("Content-Type"), "application/json");
    assert.deepEqual(await response.json(), { records: 6, matched: 3, sum: 51 });
    assert.equal(stream.locked, false);
  }
  const exact = Buffer.from('{"ok":true,"value":99}'.padEnd(bodyLimit));
  for (const ending of ["", "\n", "\r\n", " "]) {
    const response = await aggregateStream(new Blob([exact, ending]).stream(), events);
    if (ending.length && ending !== "\n") assert.equal(response.status, 413);
    else assert.deepEqual(await response.json(), { records: 1, matched: 1, sum: 99 });
  }
});

test("an oversized line cancels the input and discards earlier totals", async () => {
  for (const fragmented of [true, false]) {
    let canceled = false;
    const stream = new ReadableStream({
      start(controller) {
        const bytes = Buffer.from('{"ok":true,"value":5}\n' + " ".repeat(bodyLimit + 1) + "\n");
        if (fragmented) controller.enqueue(bytes.subarray(0, 17));
        controller.enqueue(bytes.subarray(fragmented ? 17 : 0));
      },
      cancel() { canceled = true; },
    });
    const response = await aggregateStream(stream, events);
    assert.equal(response.status, 413);
    assert.equal(await response.text(), "");
    assert.equal(canceled, true);
    assert.equal(stream.locked, false);
  }
  const broken = new ReadableStream({ pull() { throw new Error("upload failed"); } });
  await assert.rejects(aggregateStream(broken, events), /upload failed/);
  assert.equal(broken.locked, false);
});

test("a byte reader uses bounded views and keeps request state outside Wasm", async () => {
  await Promise.all(Array.from({ length: 12 }, async (_, i) => {
    const row = Buffer.from('{"ok":true,"value":' + i + '}\n');
    const count = Math.ceil((bodyLimit + 1) * 4 / row.length);
    const bytes = Buffer.from(row.toString().repeat(count));
    let offset = 0;
    let released = false;
    const body = {
      getReader({ mode }) {
        assert.equal(mode, "byob");
        return {
          async readAtLeast(minimum, view) {
            assert.equal(view.buffer.byteLength, bodyLimit + 1);
            assert.ok(minimum > 0 && minimum <= view.length);
            await Promise.resolve();
            assert.equal(events.field(Buffer.from("{}"), "x".repeat(keyLimit)).status, 404);
            const start = view.byteOffset;
            const n = bytes.copy(view, 0, offset, offset + minimum);
            offset += n;
            return { done: !n, value: new Uint8Array(view.buffer.transfer(), start, n) };
          },
          releaseLock() { released = true; },
        };
      },
    };
    const result = await aggregateStream(body, events);
    assert.deepEqual(await result.json(), { records: count, matched: count, sum: count * i });
    assert.equal(released, true);
  }));
});

test("length hints bound the first read without changing EOF or line framing", async () => {
  const { createWorker } = await import("../examples/events/fetch.js");
  const worker = createWorker(events);
  const line = Buffer.from('{"ok":true,"value":7,"tag":"雪"}\n');
  const full = bodyLimit + 1;

  async function run(bytes, hint, expectedReads, status = 200) {
    const reads = [];
    let offset = 0;
    let canceled = false;
    let released = false;
    const body = {
      getReader({ mode }) {
        assert.equal(mode, "byob");
        return {
          async readAtLeast(n, target) {
            reads.push([target.buffer.byteLength, n]);
            const start = target.byteOffset;
            const count = bytes.copy(target, 0, offset, offset + n);
            offset += count;
            return { value: new Uint8Array(target.buffer.transfer(), start, count), done: count === 0 };
          },
          cancel() { canceled = true; },
          releaseLock() { released = true; },
        };
      },
    };
    const headers = new Headers();
    if (hint !== null) headers.set("Content-Length", hint);
    const response = await worker.fetch({ url: "https://example.org/events", method: "POST", body, headers });
    assert.equal(response.status, status);
    assert.deepEqual(reads, expectedReads, String(hint));
    assert.equal(canceled, status === 413);
    assert.equal(released, true);
    if (status === 200) assert.deepEqual(await response.json(), events.aggregate(bytes));
  }

  const n = line.length + 1;
  await run(line, line.length, [[n, n]]);
  await run(line, 1000, [[1001, 1001]]);
  await run(line, 1, [[2, 2], [full, full - 2]]);
  await run(line, line.length - 1, [[n - 1, n - 1], [full, full - n + 1]]);
  for (const hint of [null, 0, -1, "x", "1.5", "1e999", bodyLimit, bodyLimit + 9999]) {
    await run(line, hint, [[full, full]]);
  }
  await run(Buffer.alloc(full, 32), 1, [[2, 2], [full, full - 2]], 413);
});

test("underestimated byte and regular streams grow once and still enforce the maximum line", async () => {
  const row = '{"ok":true,"value":17,"tag":"雪"}\n';
  const bytes = Buffer.from(row.repeat(3000));
  for (const stream of [new Blob([bytes]).stream(), new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 3));
      controller.enqueue(bytes.subarray(3));
      controller.close();
    },
  })]) {
    const response = await aggregateStream(stream, events, "2");
    assert.deepEqual(await response.json(), { records: 3000, matched: 3000, sum: 51000 });
    assert.equal(stream.locked, false);
  }
  const over = new ReadableStream({
    start(controller) { controller.enqueue(Buffer.alloc(bodyLimit + 1)); },
  });
  assert.equal((await aggregateStream(over, events, "2")).status, 413);
});

test("streaming preserves the exact numeric token above the JS safe integer range", async () => {
  const row = '{"ok":true,"value":4294967295}\n';
  const block = Buffer.from(row.repeat(1024));
  let remaining = 2048;
  const input = new ReadableStream({
    pull(controller) {
      if (remaining-- > 0) controller.enqueue(block);
      else {
        controller.enqueue(Buffer.from(row));
        controller.close();
      }
    },
  });
  const result = await aggregateStream(input, events);
  const sum = 2097153n * 4294967295n;
  assert.equal(await result.text(), `{"records":2097153,"matched":2097153,"sum":${sum}}`);
});

test("workerd isolates concurrent selections and sums fragmented event batches", async t => {
  const { createTestHarness } = await import("wrangler");
  const server = createTestHarness({ workers: [{ configPath: "./examples/events/wrangler.jsonc" }] });
  t.after(() => server.close());
  const { url } = await server.listen();
  const post = (path, body) => fetch(new URL(path, url), { method: "POST", body, duplex: "half" });
  const chunks = new ReadableStream({
    start(controller) {
      for (const b of Buffer.from('{"ok":true,"value":17,"tag":"雪"}\r\n{"ok":false,"value":7}\n{}')) {
        controller.enqueue(Uint8Array.of(b));
      }
      controller.close();
    },
  });
  assert.deepEqual(await (await post("/events", chunks)).json(), { records: 3, matched: 1, sum: 17 });
  assert.equal((await post("/field?key=k", " ".repeat(bodyLimit + 1))).status, 413);
  assert.equal((await post("/field?key=k", '{"k":1,"bad":}')).status, 400);
  assert.equal((await post("/field?key=k", '{"nested":{"k":2}}')).status, 404);
  // EOF can coincide exactly with a full BYOB read, including an unfinished row.
  const fullWindow = "\n" + '{"ok":true,"value":9}'.padEnd(bodyLimit);
  assert.deepEqual(await (await post("/events", fullWindow)).json(), { records: 2, matched: 1, sum: 9 });
  assert.deepEqual(await (await post("/events", "\n".repeat(bodyLimit + 1))).json(), {
    records: bodyLimit + 1, matched: 0, sum: 0,
  });
  const large = '{"ok":true,"value":11,"tag":"雪"}\n'.repeat(65536);
  assert.deepEqual(await (await post("/events", large)).json(), {
    records: 65536, matched: 65536, sum: 720896,
  });
  assert.equal((await post("/events", large + "x".repeat(bodyLimit + 1))).status, 413);
  const full = "x".repeat(bodyLimit - 8);
  assert.equal(await (await post("/field?key=k", '{"k":"' + full + '"}')).text(), '"' + full + '"');
  await Promise.all(Array.from({ length: 32 }, async (_, i) => {
    const value = JSON.stringify({ id: i, label: "雪".repeat(i) });
    const field = await post("/field?key=" + encodeURIComponent("雪" + i), '{"雪' + i + '":' + value + '}');
    const batch = await post("/events", '{"ok":true,"value":' + i + '}\n');
    assert.equal(await field.text(), value);
    assert.deepEqual(await batch.json(), { records: 1, matched: 1, sum: i });
  }));
});

test("Hono, plain JS, and Wasm return identical statuses and bytes on the benchmark corpus", async () => {
  const { cases } = await import("../bench/events/cases.js");
  const { default: hono } = await import("../bench/events/hono.js");
  const { default: plain } = await import("../bench/events/plain.js");
  const { createWorker } = await import("../examples/events/fetch.js");
  const workers = [hono, plain, createWorker(events)];
  for (const worker of workers) {
    const row = '{"ok":true,"value":7,"tag":"雪"}\n';
    const response = await worker.fetch(new Request("https://example.org/events", {
      method: "POST", body: row.repeat(8192),
    }));
    assert.deepEqual(await response.json(), { records: 8192, matched: 8192, sum: 57344 });
  }
  for (const { path, body, status, expected, label } of cases) {
    for (const worker of workers) {
      const result = await worker.fetch(new Request("https://example.org" + path, { method: "POST", body }));
      assert.equal(result.status, status, label);
      assert.deepEqual(Buffer.from(await result.arrayBuffer()), Buffer.from(expected), label);
    }
  }
});
