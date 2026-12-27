import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { memoryPercentiles, sampledCpu, sampleGroups, samplesByRun } from "../staging/sampled.js";
import { join } from "node:path";
import { compactOrders } from "../staging/upload.js";
import { compactInputs, decoderInputs, wireInputs } from "./wire-inputs.js";
import { durations } from "./upload-stats.js";

const compact = process.argv.includes("--compact");
const decoder = process.argv.includes("--lookahead");
assert.ok(!(decoder && compact));
const directory = process.argv.slice(2).find(arg => !arg.startsWith("--"));
const prefix = decoder ? "group-lookahead-" : compact ? "group-compact-" : "group-wire-";
const load = tag => JSON.parse(readFileSync(directory ? join(directory, tag + ".json")
  : new URL("../results/" + prefix + tag + ".json", import.meta.url)));
const inputs = decoder ? decoderInputs() : compact ? compactInputs() : wireInputs();
const labels = inputs.map(f => f.label);
const variants = decoder ? ["phases"] : ["jswire", "wasmwire"];
const runs = ["a4", "b8", "c8", "d4"].map(load);
const producer = decoder ? null : load("encode");
const observations = load("metrics");
const separateWarmups = compact || decoder;
const firstWarm = 1024 + inputs.length;
const metrics = separateWarmups ? observations.filter(r => Number(r.responseBodyBytes) < firstWarm) : observations;
if (separateWarmups) {
  const warm = observations.filter(r => Number(r.responseBodyBytes) >= firstWarm);
  assert.ok(warm.length && warm.every(r => Number(r.responseBodyBytes) < firstWarm + inputs.length));
  assert.equal(warm.length + metrics.length, observations.length);
  samplesByRun(warm, runs);
  console.log("Analytics samples, warm-ups excluded, timed samples, timed startups");
  console.log(observations.length, warm.length, metrics.length, metrics.filter(r => r.startupCpuTimeUs > 0).length);
}
const rank = (values, p = 0.5) => values.toSorted((a, b) => a - b)[Math.ceil(p * values.length) - 1];
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");

assert.deepEqual(runs.map(r => r.clients), [4, 8, 8, 4]);
for (const { samples, clients, rounds, node } of runs) {
  assert.equal(node, producer?.version ?? runs[0].node);
  assert.equal(rounds, compact ? 4 : 6);
  const size = variants.length * inputs.length * clients;
  assert.equal(samples.length, (rounds + 1) * size);
  const orders = new Set();
  const positions = labels.map(() => new Set());
  const neighbors = new Set();
  for (let round = -1; round < rounds; round++) {
    const group = samples.slice((round + 1) * size, (round + 2) * size);
    const order = inputs.map((_, i) => group[variants.length * i * clients].label);
    assert.deepEqual(order.toSorted(), labels.toSorted());
    if (round >= 0) {
      orders.add(order.join());
      for (const [i, label] of order.entries()) {
        positions[i].add(label);
        if (i) neighbors.add(order[i - 1] + "/" + label);
      }
      if (compact) assert.deepEqual(order, compactOrders[round].map(i => labels[i]));
    }
    for (const [i, s] of group.entries()) {
      const pos = Math.floor(i / clients) % variants.length;
      assert.equal(s.label, order[Math.floor(i / (clients * variants.length))]);
      const reverse = variants.length > 1 && round % 2 === 1;
      assert.equal(s.variant, variants[reverse ? 1 - pos : pos]);
      assert.equal(s.position, round < 0 ? -1 : pos);
      assert.equal(s.round, round);
      assert.equal(s.phase, round < 0 ? "warmup" : "timed");
      assert.equal(s.index, (round + 1) * size + i);
      assert.equal(s.lane, i % clients);
      assert.ok(s.ok && s.status === 200 && s.outcome === "ok" && s.mode === "pooled");
      assert.ok(Object.values(durations(s)).every(n => Number.isFinite(n) && n >= 0));
    }
  }
  assert.equal(orders.size, rounds);
  if (decoder) {
    assert.ok(positions.every(p => p.size === labels.length));
    assert.equal(neighbors.size, labels.length * (labels.length - 1));
  }
}

if (producer) {
  console.log("Producer bytes, median thread CPU and elapsed microseconds per batch item");
  for (const input of inputs) {
    const rows = producer.samples.filter(r => r.label === input.label);
    assert.equal(rows.length, 60);
    assert.ok(rows.every((r, i) => r.round === i && r.bytes === rows[0].bytes && r.wallUs > 0 && r.cpuUs > 0));
    // Deflate output can differ across zlib versions.
    if (!input.label.startsWith("gzip")) assert.equal(rows[0].bytes, input.body.length);
    row(input.label, rows[0].bytes, rank(rows.map(s => s.cpuUs)), rank(rows.map(s => s.wallUs)));
  }
}

const grouped = samplesByRun(metrics, runs);
const timed = runs.flatMap(run => run.samples.filter(s => s.phase === "timed"));
console.log("Timed requests, socket reuse, first flags, locations");
console.log(timed.length, timed.filter(s => s.reused).length, timed.filter(s => s.first).length,
  [...new Set(timed.map(s => s.colo))]);
for (const clients of [4, 8]) {
  const selected = runs.filter(r => r.clients === clients);
  console.log("Clients, variant, input, n, median write, wait, Worker wall, total, p95 total (ms)");
  for (const variant of variants) {
    for (const label of labels) {
      const rows = selected.flatMap(r => r.samples.filter(s => s.variant === variant && s.label === label && s.phase === "timed"));
      const times = ["write", "wait", "wall", "total"].map(k => rank(rows.map(s => durations(s)[k])).toFixed(2));
      row(clients, variant, label, rows.length, ...times, rank(rows.map(s => s.ms), 0.95).toFixed(2));
    }
  }
}
console.log("Clients, variant, input, samples, mean / median / p95 CPU (us), median / p95 isolate memory (MiB)");
for (const clients of [4, 8, "all"]) {
  for (const variant of variants) {
    const rows = grouped.filter(g => clients === "all" || g.clients === clients)
      .flatMap(g => g.group.filter(s => s.variant === variant));
    const cpu = sampledCpu(rows, inputs);
    assert.equal(cpu.reduce((n, s) => n + s.count, 0), rows.length);
    assert.equal(cpu.length, labels.length);
    for (const { label, group } of sampleGroups(rows, inputs)) {
      const { count, meanUs, p50Us, p95Us } = cpu.find(s => s.label === label);
      row(clients, variant, label, count, meanUs.toFixed(1), p50Us, p95Us,
        ...memoryPercentiles(group).map(bytes => (bytes / 2 ** 20).toFixed(2)));
    }
  }
}

if (decoder) {
  console.log("Run, distribution, weighted mean CPU (us) in fixed / compact / lookahead order");
  for (const [i, { group }] of grouped.entries()) {
    const cpu = sampledCpu(group, inputs);
    assert.equal(cpu.length, inputs.length);
    for (const suffix of ["", "-long"]) {
      const results = cpu.filter(s => s.label.endsWith("-long") === Boolean(suffix));
      row(i + 1, suffix ? "long" : "normal", ...results.map(s => s.meanUs.toFixed(1)));
    }
  }
}

const target = decoder ? "lookahead" : compact ? "compact" : "binary";
console.log("Run, variant, distribution, median total (ms) in input order,", target, "wins over each control");
for (const [i, run] of runs.entries()) {
  for (const variant of variants) {
    const rows = run.samples.filter(s => s.variant === variant && s.phase === "timed");
    const median = (label, round) => rank(rows.filter(s => s.label === label &&
      (round === undefined || s.round === round)).map(s => s.ms));
    for (const suffix of separateWarmups ? ["", "-long"] : [""]) {
      const formats = labels.filter(label => label.endsWith("-long") === Boolean(suffix));
      const wins = other => Array.from({ length: run.rounds }, (_, r) =>
        median(target + suffix, r) < median(other, r)).filter(Boolean).length;
      row(i + 1, variant, suffix ? "long" : "normal", ...formats.map(label => median(label).toFixed(2)),
        ...formats.slice(0, -1).map(wins));
    }
  }
}

console.log("Variant, input, samples with zero startup CPU, mean CPU (us)");
for (const variant of variants) {
  const rows = metrics.filter(r => r.variant === variant && Number(r.startupCpuTimeUs) === 0);
  for (const s of sampledCpu(rows, inputs)) row(variant, s.label, s.count, s.meanUs.toFixed(1));
}

if (compact && !directory) {
  const kernel = load("kernel");
  assert.deepEqual(kernel.names, ["binary", "compact", "lookahead"]);
  console.log("Distribution, extensions, median ns per record by decoder, median paired speedup, lookahead wins");
  for (const { long, extensions, samples } of kernel.cases) {
    assert.equal(samples.length, kernel.rounds);
    assert.ok(samples.every(s => s.length === 3 && s.every(n => Number.isFinite(n) && n > 0)));
    const medians = kernel.names.map((_, i) => rank(samples.map(s => s[i])).toFixed(3));
    const ratios = samples.map(([, original, lookahead]) => original / lookahead);
    row(long ? "long" : "normal", extensions, ...medians, rank(ratios).toFixed(2), ratios.filter(r => r > 1).length);
  }
}
