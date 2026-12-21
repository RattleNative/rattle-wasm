// Each four-line group is 256 bytes. One rejection fails each predicate.
export function latencyBatch(blocks) {
  const group = [
    { cached: false, status: 200, duration_ms: 7 },
    { cached: true, status: 200, duration_ms: 0 },
    { cached: false, status: 299, duration_ms: 37 },
    { cached: false, status: 500, duration_ms: 999 },
  ].map(row => JSON.stringify(row).padEnd(63) + "\n").join("");
  const groups = 64 * blocks;
  return {
    label: blocks === 1 ? "stats-16KiB" : "stats-1MiB", path: "/http/latency", status: 200,
    body: group.repeat(groups),
    expected: JSON.stringify({
      records: groups * 4, matched: groups * 2, count: groups * 2, sum: groups * 44, min: 7, max: 37,
    }),
  };
}

export const statsInputs = [latencyBatch(1), latencyBatch(64)];
