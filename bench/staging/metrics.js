import { variants } from "./variants.js";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const [profile, ...files] = process.argv.slice(2);
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!profile || !account || !files.length) throw new Error("Supply an account, profile, and result files");
const runs = files.map(file => JSON.parse(readFileSync(file)));
const from = Math.min(...runs.map(r => r.started)) - 10000;
const to = Math.max(...runs.map(r => r.ended)) + 10000;
const endpoints = JSON.parse(readFileSync("endpoints.json"));
function cf(...args) {
  return JSON.parse(execFileSync("cf", [...args, "--profile", profile], { maxBuffer: 16 * 1024 * 1024 }));
}

// Deleted Workers can have identical placeholders for scriptName in Analytics.
// Resolve each immutable version from the invocation logs before querying SQL.
const versions = new Map();
for (const variant of variants(endpoints)) {
  const name = new URL(endpoints[variant]).hostname.split(".")[0];
  const query = {
    queryId: name, view: "events", limit: 500, timeframe: { from, to },
    parameters: { filters: [{ key: "$workers.scriptName", type: "string", operation: "eq", value: name }] },
  };
  const logs = cf("o11y", "telemetry", "query", "--body", JSON.stringify(query)).events.events;
  const ids = new Set(logs.map(log => log.$workers.scriptVersion.id));
  const [id] = ids;
  if (ids.size !== 1 || !/^[a-f0-9-]{32,36}$/i.test(id) || versions.has(id)) {
    throw new Error("Expected one distinct deployment version per Worker");
  }
  versions.set(id, variant);
}
const sql = `SELECT scriptVersion, timestamp, cpuTimeUs, startupCpuTimeUs, memoryUsageBytes,
  wasmMemoryBytes, sampleInterval, fullGcCount, gcTimeUs, responseBodyBytes, httpResponseStatus, status
  FROM events.workersInvocations WHERE scriptVersion IN ('${[...versions.keys()].join("','")}')
  ORDER BY timestamp LIMIT 1500 FORMAT JSON`;
const { data } = cf("sql", "query", sql, "--scope-account", account,
  "--time-since", new Date(from).toISOString(), "--time-until", new Date(to).toISOString());
if (data.length >= 1500 || new Set(data.map(r => r.scriptVersion)).size !== versions.size ||
    data.some(r => !versions.has(r.scriptVersion))) {
  throw new Error("Expected samples from all versions below the query limit");
}
console.log(JSON.stringify(data.map(({ scriptVersion, ...r }) => ({ ...r, variant: versions.get(scriptVersion) }))));
