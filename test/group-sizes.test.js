import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { sizeInputs } from "../bench/groups/size-inputs.js";
import { sizeWorker } from "../bench/groups/sizes.js";
import { validateFormats } from "../bench/groups/format-stats.js";
import { schedule } from "../bench/groups/shared-inputs.js";
import { selectedVariants, variants } from "../bench/staging/variants.js";
import { producers } from "../build/group-sdk/reports.js";
import { encodeRows } from "../bench/groups/wire-inputs.js";

const { latency } = producers;
const inputs = sizeInputs(latency.contentType);
test("small-batch comparison uses the generated route and producer with all sizes and media", async () => {
  assert.deepEqual(selectedVariants(["--group-sizes"]), ["sizes"]);
  assert.deepEqual(variants({ sizes: "local" }), ["sizes"]);
  const module = new WebAssembly.Module(readFileSync("build/group-sdk/reports.wasm"));
  const app = sizeWorker(module);
  const post = (id, type, body) => app.fetch(new Request("https://example.org/latency?cell=" + id,
    { method: "POST", headers: { "Content-Type": type }, body }));
  assert.equal((await post("32", "application/json", "{}")).status, 404);
  assert.equal((await post("01", "application/json", "{}")).status, 415);
  await Promise.all(inputs.map(async f => {
    const body = f.arm === "compact" ? latency.encode(f.rows) : encodeRows(f.rows, f.arm);
    assert.equal(body.length, f.bytes);
    const res = await post(f.label, f.type, body);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), f.expected);
  }));
});

test("the size report validates wire lengths without diagnostic reader counters", () => {
  const samples = schedule(4, 3).flatMap(({ round, cells }, i) => cells.map((cell, lane) => ({
    variant: "sizes", cell, index: i * 4 + lane, lane, round, first: false, reused: true,
    bytes: inputs[cell].bytes, producerUs: 0, encodedMs: 0, readyMs: 1,
    sentMs: 2, headersMs: 3, ms: 4, cpu: 0, wall: 1, status: 200, ok: true, outcome: "ok",
  })));
  const run = { samples, clients: 4, rounds: 3 };
  assert.equal(validateFormats(run, inputs, "sizes").length, 48);
  samples[0].bytes++;
  assert.throws(() => validateFormats(run, inputs, "sizes"));
});

test("the recorded size comparison preserves missing samples and pools available observations", () => {
  const report = execFileSync(process.execPath, ["bench/groups/format-report.js", "--sizes"], { encoding: "utf8" });
  assert.match(report, /^1152 1152 0 .* 403 358 0 /m);
  assert.match(report, /^\| 1 \| 1 .* \| n\/a \| n\/a \| n\/a \| 0.30 \|$/m);
  assert.match(report, /^\| all \| 4096 .* \| 6.06 \| 1.42 \| 4.28 \|$/m);
});
