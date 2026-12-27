import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { memoryPercentiles, sampledCpu, sampleGroups, samplesByRun } from "../staging/sampled.js";
import { join } from "node:path";
import { wireInputs } from "./wire-inputs.js";
import { durations } from "./upload-stats.js";

const directory = process.argv[2];
const load = tag => JSON.parse(readFileSync(directory ? join(directory, tag + ".json")
  : new URL("../results/group-wire-" + tag + ".json", import.meta.url)));
const inputs = wireInputs();
const labels = inputs.map(f => f.label);
const variants = ["jswire", "wasmwire"];
const runs = ["a4", "b8", "c8", "d4"].map(load);
const producer = load("encode");
const metrics = load("metrics");
const rank = (values, p = 0.5) => values.toSorted((a, b) => a - b)[Math.ceil(p * values.length) - 1];
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");

assert.deepEqual(runs.map(r => r.clients), [4, 8, 8, 4]);
for (const { samples, clients, rounds, node } of runs) {
  assert.equal(node, producer.version);
  assert.equal(rounds, 6);
  assert.equal(samples.length, 42 * clients);
  const orders = new Set();
  for (let round = -1; round < rounds; round++) {
    const group = samples.slice((round + 1) * 6 * clients, (round + 2) * 6 * clients);
    const order = [0, 2, 4].map(i => group[i * clients].label);
    assert.deepEqual(order.toSorted(), labels.toSorted());
    if (round >= 0) orders.add(order.join());
    for (const [i, s] of group.entries()) {
      const pos = Math.floor(i / clients) % 2;
      assert.equal(s.label, order[Math.floor(i / (clients * 2))]);
      assert.equal(s.variant, variants[pos ^ Number(round % 2 === 1)]);
      assert.equal(s.position, round < 0 ? -1 : pos);
      assert.equal(s.round, round);
      assert.equal(s.phase, round < 0 ? "warmup" : "timed");
      assert.equal(s.index, (round + 1) * clients * 6 + i);
      assert.equal(s.lane, i % clients);
      assert.ok(s.ok && s.status === 200 && s.outcome === "ok" && s.mode === "pooled");
      assert.ok(Object.values(durations(s)).every(n => Number.isFinite(n) && n >= 0));
    }
  }
  assert.equal(orders.size, 6);
}

console.log("Producer bytes, median thread CPU and elapsed microseconds per batch item");
for (const input of inputs) {
  const rows = producer.samples.filter(r => r.label === input.label);
  assert.equal(rows.length, 60);
  assert.ok(rows.every((r, i) => r.round === i && r.bytes === rows[0].bytes && r.wallUs > 0 && r.cpuUs > 0));
  // Deflate output can differ across zlib versions.
  if (input.label !== "gzip") assert.equal(rows[0].bytes, input.body.length);
  row(input.label, rows[0].bytes, rank(rows.map(s => s.cpuUs)), rank(rows.map(s => s.wallUs)));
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

console.log("Run, variant, median JSONL / gzip / binary total (ms), binary wins over JSONL / gzip in six rounds");
for (const [i, run] of runs.entries()) {
  for (const variant of variants) {
    const rows = run.samples.filter(s => s.variant === variant && s.phase === "timed");
    const median = (label, round) => rank(rows.filter(s => s.label === label &&
      (round === undefined || s.round === round)).map(s => s.ms));
    const wins = other => Array.from({ length: 6 }, (_, r) => median("binary", r) < median(other, r)).filter(Boolean).length;
    row(i + 1, variant, ...labels.map(label => median(label).toFixed(2)), wins("jsonl"), wins("gzip"));
  }
}

console.log("Variant, input, samples with zero startup CPU, mean CPU (us)");
for (const variant of variants) {
  const rows = metrics.filter(r => r.variant === variant && Number(r.startupCpuTimeUs) === 0);
  for (const s of sampledCpu(rows, inputs)) row(variant, s.label, s.count, s.meanUs.toFixed(1));
}
