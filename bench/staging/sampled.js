// Workers Analytics has no request identifier for joining these samples to
// the client. Group only inputs with a unique response length and status.
export function sampledCpu(rows, inputs) {
  const results = [];
  for (const input of inputs) {
    const bytes = Buffer.byteLength(input.expected);
    const same = other => other.status === input.status && Buffer.byteLength(other.expected) === bytes;
    if (inputs.filter(same).length !== 1) continue;
    let count = 0;
    let weighted = 0;
    let total = 0;
    for (const row of rows) {
      if (row.status !== "success" || row.httpResponseStatus !== input.status ||
          Number(row.responseBodyBytes) !== bytes) continue;
      const weight = Number(row.sampleInterval);
      if (!Number.isFinite(row.cpuTimeUs) || !Number.isFinite(weight) || weight <= 0) {
        throw new Error("Invalid CPU measurement or sample weight");
      }
      count++;
      weighted += weight * row.cpuTimeUs;
      total += weight;
    }
    if (count) results.push({ label: input.label, count, meanUs: weighted / total });
  }
  return results;
}
