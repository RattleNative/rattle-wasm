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

// All four rows match. Exercise the first, middle, and last member positions
// and require a full structural scan of the array of objects on the last row.
function nestedBatch(blocks) {
  const group = [
    { tags: [1, 2], cached: false, status: 200, duration_ms: 7 },
    { cached: false, meta: { id: 3 }, status: 201, duration_ms: 0 },
    { cached: false, status: 299, duration_ms: 37, tags: [1, 2] },
    { cached: false, status: 200, duration_ms: 16, x: [{ id: 4 }] },
  ].map(row => JSON.stringify(row).padEnd(63) + "\n").join("");
  const groups = 64 * blocks;
  return {
    label: blocks === 1 ? "nested-16KiB" : "nested-1MiB", path: "/http/latency", status: 200,
    body: group.repeat(groups),
    expected: JSON.stringify({
      records: groups * 4, matched: groups * 4, count: groups * 4, sum: groups * 60, min: 0, max: 37,
    }),
  };
}

export const nestedInputs = [nestedBatch(1), nestedBatch(64)];

// Use distinct response lengths so Analytics can separate the three sizes.
export const bufferInputs = [
  { ...statsInputs[0], label: "64B", body: statsInputs[0].body.slice(0, 64),
    expected: JSON.stringify({ records: 1, matched: 1, count: 1, sum: 7, min: 7, max: 7 }) },
  { ...statsInputs[0], label: "1KiB", body: statsInputs[0].body.slice(0, 1024),
    expected: JSON.stringify({ records: 16, matched: 8, count: 8, sum: 176, min: 7, max: 37 }) },
  statsInputs[0],
];

export function selectInputs(args, fallback) {
  if (args.includes("--buffers")) return bufferInputs;
  if (args.includes("--nested")) return nestedInputs;
  if (args.includes("--stats")) return statsInputs;
  return fallback;
}
