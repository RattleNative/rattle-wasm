// Workers Analytics has no request identifier for joining these samples to
// the client. Group only inputs with a unique response length and status.
export function* sampleGroups(rows, inputs) {
  for (const input of inputs) {
    const bytes = Buffer.byteLength(input.expected);
    const same = other => other.status === input.status && Buffer.byteLength(other.expected) === bytes;
    if (inputs.filter(same).length !== 1) continue;
    const group = rows.filter(row => row.status === "success" && row.httpResponseStatus === input.status &&
      Number(row.responseBodyBytes) === bytes);
    if (group.length) yield { label: input.label, group };
  }
}

function weight(row) {
  const n = Number(row.sampleInterval);
  if (!Number.isFinite(n) || n <= 0) throw new Error("Invalid sample weight");
  return n;
}

export function sampledCpu(rows, inputs) {
  const results = [];
  for (const { label, group } of sampleGroups(rows, inputs)) {
    let weighted = 0;
    let total = 0;
    for (const row of group) {
      if (!Number.isFinite(row.cpuTimeUs) || row.cpuTimeUs < 0) throw new Error("Invalid CPU measurement");
      const n = weight(row);
      weighted += n * row.cpuTimeUs;
      total += n;
    }
    const [p50Us, p95Us] = weightedPercentiles(group, "cpuTimeUs");
    results.push({ label, count: group.length, meanUs: weighted / total, p50Us, p95Us });
  }
  return results;
}

export function memoryPercentiles(rows) {
  if (!rows.length || rows.some(r => !Number.isFinite(r.memoryUsageBytes) || r.memoryUsageBytes < 0)) {
    throw new Error("Invalid memory measurement");
  }
  return weightedPercentiles(rows, "memoryUsageBytes");
}

// Nearest ranks after accounting for the number of invocations represented
// by each sample. Preserve the original unit and precision.
function weightedPercentiles(rows, key) {
  const sorted = rows.toSorted((a, b) => a[key] - b[key]);
  const total = rows.reduce((n, row) => n + weight(row), 0);
  return [0.5, 0.95].map(p => {
    let n = 0;
    return sorted.find(row => (n += weight(row)) >= total * p)[key];
  });
}

// Analytics timestamps have second precision. A sample must belong to
// exactly one client run, including the second containing its first request.
// Apply any explicit clock tolerance before rounding the first second.
// Overlapping windows still fail if a sample could belong to both runs.
export function samplesByRun(rows, runs, skewMs = 0) {
  if (!Number.isInteger(skewMs) || skewMs < 0 || skewMs > 1000) throw new Error("Invalid clock tolerance");
  const groups = runs.map(({ clients, started, ended }) => ({
    clients, start: Math.floor((started - skewMs) / 1000) * 1000, ended: ended + skewMs, group: [],
  }));
  for (const row of rows) {
    const time = Date.parse(row.timestamp.replace(" ", "T") + "Z");
    const matches = groups.filter(run => time >= run.start && time <= run.ended);
    if (matches.length !== 1) throw new Error("Ambiguous Analytics run");
    matches[0].group.push(row);
  }
  return groups;
}

// Startup percentiles describe only the sampled invocations that reported
// startup CPU. Keep observed event counts separate from weighted estimates.
export function sampledResources(rows) {
  if (!rows.length) throw new Error("Missing resource samples");
  let weightedGc = 0;
  let total = 0;
  let fullGc = 0;
  let withGc = 0;
  for (const row of rows) {
    const n = weight(row);
    const fields = [row.startupCpuTimeUs, row.gcTimeUs, row.fullGcCount, row.wasmMemoryBytes];
    if (fields.some(v => !Number.isSafeInteger(v) || v < 0)) throw new Error("Invalid resource measurement");
    total += n;
    weightedGc += row.gcTimeUs * n;
    fullGc += row.fullGcCount;
    if (row.gcTimeUs > 0) withGc++;
  }
  const starts = rows.filter(r => r.startupCpuTimeUs > 0);
  return {
    count: rows.length, starts: starts.length,
    startupUs: starts.length ? weightedPercentiles(starts, "startupCpuTimeUs") : null,
    memoryBytes: memoryPercentiles(rows), wasmBytes: weightedPercentiles(rows, "wasmMemoryBytes"),
    withGc, fullGc, meanGcUs: weightedGc / total, gcUs: weightedPercentiles(rows, "gcTimeUs"),
  };
}
