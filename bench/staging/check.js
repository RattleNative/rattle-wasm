// Exercise the exact deployable JS and Wasm in local workerd before uploading.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { measureFormats } from "./formats.js";
import { measureShared } from "./shared.js";
import { measureUpload } from "./upload.js";
import { measure } from "./client.js";
import { selectInputs } from "./stats.js";
import { selectedVariants } from "./variants.js";

// Exercise a single local isolate with uploads held below the first read
// threshold. A normal burst can finish without overlapping in one isolate.
async function checkOverlap(origin, count, fixture, slots) {
  const body = fixture ? Buffer.from(fixture.body) : Buffer.alloc(1048576, 65);
  const uploads = Array.from({ length: count }, () => request(new URL(fixture?.path ?? "/words", origin), {
    method: "POST", headers: { "X-Stage-Key": "local", "Content-Length": body.length },
    signal: AbortSignal.timeout(10000),
  }));
  try {
    const replies = uploads.map(async upload => {
      const [response] = await once(upload, "response");
      assert.equal(response.statusCode, 200);
      let text = "";
      for await (const chunk of response) text += chunk;
      if (fixture) {
        assert.equal(text, fixture.expected);
        return response.headers["x-stage-spare"];
      }
      assert.deepEqual(JSON.parse(text), { lines: 0, words: 1, bytes: 1048576 });
      return Number(response.headers["x-stage-width"]);
    });
    for (const upload of uploads) upload.write(body.subarray(0, 4096));
    const finish = delay(150).then(() => {
      const rest = body.subarray(4096);
      for (const upload of uploads) upload.end(rest);
    });
    const [results] = await Promise.all([Promise.all(replies), finish]);
    if (fixture) {
      if (slots !== undefined) {
        if (!slots) return;
        const hits = Math.min(slots, count);
        assert.deepEqual(results.sort(), [...Array(hits).fill("hit"), ...Array(count - hits).fill("sized")]);
        console.log(count, "overlapping uploads, buffers reused:", hits);
        return;
      }
      assert.deepEqual(results.sort(), ["hit", ...Array(count - 1).fill("miss")]);
      console.log(count, "overlapping uploads, one reused buffer");
      return;
    }
    const widths = results;
    assert.deepEqual(widths.sort(), Array.from({ length: count }, (_, i) => i < count - 2 ? 1 : 2));
    console.log(count, "overlapping uploads,", widths.filter(n => n === 2).length, "double reads");
  } finally {
    for (const upload of uploads) upload.destroy();
  }
}

const root = resolve(process.argv[2]);
const workers = [];
const endpoints = {};
try {
  for (const name of selectedVariants(process.argv)) {
    const dir = resolve(root, name);
    const bundle = ".cloudflare/output/v1/workers/default/bundle";
    const modules = ['(name = "worker.js", esModule = embed "' + bundle + '/worker.js")'];
    for (const file of readdirSync(resolve(dir, bundle))) {
      if (/^[a-zA-Z0-9_.-]+\.wasm$/.test(file)) {
        modules.push(`(name = "${file}", wasm = embed "${bundle}/${file}")`);
      }
    }
    const config = resolve(dir, "local.capnp");
    writeFileSync(config, `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "app", worker = (
    compatibilityDate = "2026-12-01",
    bindings = [(name = "STAGE_KEY", text = "local")],
    modules = [${modules.join(", ")}]
  ))],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "app")]
);`);
    const proc = spawn("node_modules/.bin/workerd", ["serve", "--control-fd=1", config],
      { stdio: ["ignore", "pipe", "inherit"] });
    workers.push(proc);
    const lines = createInterface({ input: proc.stdout });
    const { value } = await lines[Symbol.asyncIterator]().next();
    lines.close();
    endpoints[name] = "http://127.0.0.1:" + JSON.parse(value).port;
    assert.equal((await fetch(endpoints[name])).status, 404);
  }
  if (endpoints.edgepool || endpoints.jsplain || endpoints.compact || endpoints.formats || endpoints.sizes) {
    const run = await measureFormats(endpoints, "local", { clients: 4, rounds: 1 });
    assert.equal(run.samples.length, 80);
    if (endpoints.formats) assert.ok(run.samples.some(s => s.spare === "hit"));
    console.log(run.samples.length, "verified producer-to-Worker responses");
  } else if (endpoints.shared) {
    const run = await measureShared(endpoints, "local", { clients: 4, rounds: 1 });
    assert.equal(run.samples.length, 80);
    assert.ok(run.samples.some(s => s.spare === "hit"));
    console.log(run.samples.length, "verified shared responses");
  } else if (endpoints.jsrows || endpoints.pool4) {
    const paced = process.argv.includes("--paced");
    const run = await measureUpload(endpoints, "local", { fixtures: selectInputs(process.argv), clients: 2, paced });
    if (endpoints.pool4) {
      assert.equal(run.paced, paced);
      if (paced) assert.ok(run.samples.every(s => s.sentMs >= 190));
    }
    assert.equal(run.samples.length, 80);
    assert.ok(run.samples.every(s => s.ok && (s.variant !== "wasmbase" || s.spare === "sized")));
    for (const name of Object.keys(endpoints).filter(n => n !== "wasmbase" && n !== "jsrows")) {
      assert.ok(run.samples.some(s => s.variant === name && s.spare === "hit"));
    }
    console.log(run.samples.length, "verified runtime responses with buffer reuse");
    if (endpoints.pool4) {
      const fixture = selectInputs(process.argv)[0].wasm;
      for (const [name, slots] of [["wasmpool", 1], ["pool4", 4], ["pool8", 8]]) {
        // Warm all slots together before checking the next overlapping burst.
        await checkOverlap(endpoints[name], 8, fixture, 0);
        await checkOverlap(endpoints[name], 8, fixture, slots);
      }
    }
  } else {
    const { samples } = await measure(endpoints, "local", { fixtures: selectInputs(process.argv), clients: 2, rounds: 1 });
    assert.ok(samples.every(s => s.ok && s.first === (s.phase === "initial")));
    console.log(samples.length, "verified local staging responses");
  }
  if (process.argv.includes("--upload-timing") || process.argv.includes("--group-wire") || process.argv.includes("--group-lookahead")) {
    const run = await measureUpload(endpoints, "local", { fixtures: selectInputs(process.argv), clients: 2 });
    assert.equal(run.samples.length, process.argv.includes("--compact") ? 160 : endpoints.jsbins ? 72 : 84);
    assert.ok(run.samples.every(s => s.ok));
    console.log(run.samples.length, "verified upload timing responses");
  }
  if (endpoints.jswire) {
    const { gzipSync } = await import("node:zlib");
    const [, gzip, binary, compact] = selectInputs(process.argv);
    const extra = gzipSync(("{}".padEnd(1023) + "\n").repeat(1024) + "x");
    for (const origin of Object.values(endpoints)) {
      for (const [input, body, expected] of [
        ...(compact ? [
          [compact, Buffer.from([200, 0, 0, 128]), 400],
          [compact, Buffer.from([200, 0, 0, 128, 0, 0, 4, 0]), 400],
        ] : []),
        [binary, binary.body.subarray(0, -1), 400],
        [gzip, Buffer.from("bad"), 400],
        [gzip, gzip.body.subarray(0, -4), 400],
        [gzip, extra, 413],
      ]) {
        const response = await fetch(new URL(input.path, origin), {
          method: "POST", body, headers: { "X-Stage-Key": "local", "Content-Type": input.type },
        });
        await response.arrayBuffer();
        assert.equal(response.status, expected, input.label + " bytes " + body.length);
      }
    }
    console.log(compact ? 12 : 8, "verified wire format rejections");
  }
  if (endpoints.aligned) {
    for (const clients of [4, 8]) {
      const run = await measure(endpoints, "local", { fixtures: selectInputs(process.argv), clients });
      assert.equal(run.samples.length, 3 * (3 + 12 * clients));
      assert.ok(run.samples.every(s => s.ok));
      console.log(clients, "clients,", run.samples.length, "verified local transport responses");
    }
  }
  if (endpoints.reused) {
    const fixture = selectInputs(process.argv).at(-1);
    for (const count of [1, 4, 8]) await checkOverlap(endpoints.reused, count, fixture);
  }
  if (endpoints.adaptive) {
    for (const count of [1, 2, 4, 8]) await checkOverlap(endpoints.adaptive, count);
  }
} finally {
  await Promise.all(workers.map(proc => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    const exit = once(proc, "exit");
    proc.kill();
    return exit;
  }));
}
