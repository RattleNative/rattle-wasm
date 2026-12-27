import { selectedVariants } from "./variants.js";
import { selectInputs } from "./stats.js";
import { readFileSync } from "node:fs";
import { inputs } from "./client.js";
import { memoryPercentiles, sampleGroups, sampledCpu, samplesByRun } from "./sampled.js";

function percentiles(rows, key) {
  if (!rows.length) return ["n/a", "n/a"];
  const values = rows.map(r => r[key]).sort((a, b) => a - b);
  if (values.some(n => !Number.isFinite(n))) throw new Error("Incomplete measurement");
  return [0.5, 0.95].map(p => values[Math.ceil(values.length * p) - 1]);
}

function memoryMiB(rows) {
  return memoryPercentiles(rows).map(n => (n / 2 ** 20).toFixed(3)).join("/");
}

const fixtures = selectInputs(process.argv, inputs);
const names = selectedVariants(process.argv);
const large = new Set(fixtures.filter(f => Buffer.byteLength(f.body) === 1048576).map(f => f.label));
function reportCpu(variant, rows) {
  for (const { label, count, meanUs, p50Us, p95Us } of sampledCpu(rows, fixtures)) {
    console.log(variant, label, count, "samples, weighted mean CPU us", meanUs.toFixed(1),
      "p50/p95", [p50Us, p95Us].join("/"));
  }
}

// Give each group count an equal share even if Analytics sampled one
// response length more frequently than another in the same run.
function balancedCpu(rows) {
  const byInput = sampledCpu(rows, fixtures);
  if (byInput.length !== fixtures.length) throw new Error("Incomplete group CPU sample");
  return (byInput.reduce((sum, r) => sum + r.meanUs, 0) / byInput.length).toFixed(1);
}

const detailed = names.includes("jsbins") || names.includes("phases") || names.includes("combined") || names.includes("buffered") || names.includes("simd") || names.includes("aligned");
const pooled = [];
const windows = [];
const skew = process.argv.find(arg => arg.startsWith("--clock-skew-ms="));
const skewMs = skew ? Number(skew.slice("--clock-skew-ms=".length)) : 0;
for (const path of process.argv.slice(2).filter(arg => arg !== skew && !["--stats", "--nested", "--buffers", "--hybrid", "--runtime", "--fusion", "--handoff", "--adaptive", "--pixels", "--transport", "--bodies", "--distribution", "--groups", "--group-output", "--group-reuse", "--group-phases", "--group-ordered", "--group-batched", "--group-prefix", "--group-isolated"].includes(arg))) {
  const data = JSON.parse(readFileSync(path === "-" ? 0 : path));
  if (Array.isArray(data)) {
    if (data.some(r => !names.includes(r.variant))) throw new Error("Unexpected Analytics variant");
    for (const variant of names) {
      const rows = data.filter(r => r.variant === variant);
      if (!rows.length) throw new Error("Missing Analytics variant");
      reportCpu(variant, rows);
      if (names.includes("jsbins") || names.includes("phases") || names.includes("combined") || names.includes("aligned") || names.includes("buffered")) {
        reportCpu(variant + " zero startup", rows.filter(row => row.startupCpuTimeUs === 0));
      }
      if ((names.includes("single") || detailed) && windows.length) {
        for (const { clients, group } of samplesByRun(rows, windows, skewMs)) {
          if (names.includes("reused")) {
            console.log(variant, clients, "clients, balanced CPU us", balancedCpu(group),
              "zero startup", balancedCpu(group.filter(r => r.startupCpuTimeUs === 0)));
          }
          if (detailed) reportCpu(variant + " " + clients + " clients", group);
          console.log(variant, clients, "clients", group.length, "samples, memory MiB", memoryMiB(group));
        }
      }
      const starts = rows.filter(r => r.startupCpuTimeUs > 0);
      if (names.includes("standard") || names.includes("fused") || names.includes("single") || detailed) {
        for (const { label, group } of sampleGroups(rows, fixtures)) {
          console.log(variant, label, group.length, "samples, memory MiB", memoryMiB(group));
        }
      }
      console.log(variant, rows.length, "memory MiB", memoryMiB(rows), starts.length,
        "observed starts", "CPU us", percentiles(starts, "startupCpuTimeUs").join("/"));
    }
    continue;
  }
  const { clients, rounds, samples } = data;
  windows.push({ clients, started: data.started, ended: data.ended });
  if (samples.some(r => !r.ok || r.outcome !== "ok")) throw new Error("Unexpected response or outcome");
  if (names.includes("adaptive")) {
    for (const sample of samples) {
      const allowed = sample.variant === "double" ? [2]
        : sample.variant === "adaptive" && large.has(sample.label) ? [1, 2] : [1];
      if (!allowed.includes(sample.width)) throw new Error("Unexpected read width");
    }
  }
  const timed = samples.filter(r => r.phase === "timed");
  if (timed.length !== fixtures.length * names.length * clients * rounds ||
      new Set(timed.map(r => r.variant + ":" + r.index)).size !== timed.length) {
    throw new Error("Incomplete or duplicate timed samples");
  }
  console.log(clients, "clients", rounds, "rounds", samples.length, "requests");
  if (data.paced) console.log("Paced run with 500 ms before each large burst and a 75 s request timeout");
  if (names.includes("reused")) {
    const rows = timed.filter(r => r.variant === "reused");
    console.log(clients, "clients, timed hits", rows.filter(r => r.spare === "hit").length, "of", rows.length);
  }
  for (const { label } of fixtures) {
    for (const variant of names) {
      const rows = timed.filter(r => r.label === label && r.variant === variant);
      if (rows.length !== clients * rounds) throw new Error("Incomplete sample group");
      if (names.includes("buffered")) {
        const read = variant === "buffered" && !large.has(label) ? "buffer" : "stream";
        if (rows.some(row => row.read !== read)) throw new Error("Unexpected body reader");
      }
      if (variant === "phases") {
        if (rows.some(r => !Number.isFinite(r.headersMs) || r.headersMs < 0 || r.headersMs > r.ms)) {
          throw new Error("Invalid response header timing");
        }
        const parts = rows.map(r => ({ ...r, drainMs: +(r.ms - r.headersMs).toFixed(3) }));
        console.log(label, "headers ms", percentiles(parts, "headersMs").join("/"),
          "body ms", percentiles(parts, "drainMs").join("/"));
      }
      if (variant === "reused") {
        if (rows.some(r => !["hit", "miss"].includes(r.spare) || (r.first && r.spare === "hit"))) {
          throw new Error("Invalid buffer reuse measurement");
        }
        console.log(label, "reused buffers", rows.filter(r => r.spare === "hit").length, "of", rows.length);
      }
      if (variant === "adaptive") {
        console.log(label, "adaptive double", rows.filter(r => r.width === 2).length, "of", rows.length);
      }
      const avg = rows.reduce((n, r) => n + r.cpu, 0) / rows.length;
      console.log(label, variant, ...["ms", "cpu", "wall"].map(k => percentiles(rows, k).join("/")),
        "mean CPU", avg.toFixed(2), "first", rows.filter(r => r.first).length);
    }
  }
  if (large.size && (names.length === 3 || names.includes("fused") || names.includes("buffered"))) {
    for (const variant of names) {
      const rows = timed.filter(r => r.variant === variant && large.has(r.label));
      pooled.push(...rows);
      const wall = rows.reduce((sum, r) => sum + r.wall, 0) / rows.length;
      const cpu = rows.reduce((sum, r) => sum + r.cpu, 0) / rows.length;
      console.log(variant, "1 MiB client ms", percentiles(rows, "ms").join("/"),
        "mean wall ms", wall.toFixed(3), "mean CPU ms", cpu.toFixed(3));
    }
  }
}

if (pooled.length) {
  for (const label of [...large, "all"]) {
    const means = names.map(variant => {
      const rows = pooled.filter(r => r.variant === variant && (label === "all" || r.label === label));
      return rows.reduce((sum, r) => sum + r.cpu, 0) / rows.length;
    });
    console.log(label, "1 MiB mean CPU ms", ...means.map(n => n.toFixed(3)));
  }
}
