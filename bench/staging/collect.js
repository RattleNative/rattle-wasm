import { variants } from "./variants.js";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const run = JSON.parse(readFileSync("samples.json"));
const endpoints = JSON.parse(readFileSync("endpoints.json"));
const profile = process.argv[2];
const events = new Map();
for (const variant of variants(endpoints)) {
  const name = new URL(endpoints[variant]).hostname.split(".")[0];
  const query = {
    queryId: name, view: "events", limit: 500,
    timeframe: { from: run.started - 30000, to: run.ended + 10000 },
    parameters: { filters: [{ key: "$workers.scriptName", type: "string", operation: "eq", value: name }] },
  };
  const result = JSON.parse(execFileSync("cf", [
    "o11y", "telemetry", "query", ...(profile ? ["--profile", profile] : []),
    "--body", JSON.stringify(query),
  ], { maxBuffer: 16 * 1024 * 1024 }));
  for (const { $metadata: meta, $workers: worker } of result.events.events) {
    if (worker?.scriptName === name && meta?.rayId && worker.outcome) {
      events.set(variant + meta.rayId.toLowerCase(), worker);
    }
  }
}

// Drop request identifiers, headers, URLs, and account details before export.
let missing = 0;
for (const sample of run.samples) {
  const log = events.get(sample.variant + sample.ray.toLowerCase());
  delete sample.ray;
  if (!log || !Number.isFinite(log.cpuTimeMs) || !Number.isFinite(log.wallTimeMs)) {
    missing++;
    continue;
  }
  sample.cpu = log.cpuTimeMs;
  sample.wall = log.wallTimeMs;
  sample.outcome = log.outcome;
}
if (missing) {
  console.error(`Missing ${missing} of ${run.samples.length} invocation logs. Retry after ingestion.`);
  process.exitCode = 1;
} else {
  console.log(JSON.stringify(run));
}
