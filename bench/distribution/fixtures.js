// Each group has six qualifying latencies and two predicate failures.
// Keep all four bins populated and the output sizes distinct in Analytics.
export function distributions() {
  const rows = [0, 9, 10, 99, 100, 4000, 25, 5000].map((duration_ms, i) =>
    JSON.stringify({ cached: i === 6, status: i === 7 ? 500 : 200, duration_ms }).padEnd(63) + "\n").join("");
  const pixels = Buffer.from([255, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255, 128, 255, 255, 255, 64]);
  const inputs = [];
  for (const [size, n] of [["16KiB", 32], ["1MiB", 2048]]) {
    inputs.push({
      label: "latency-" + size, path: "/latency", status: 200, body: rows.repeat(n),
      expected: JSON.stringify({ records: n * 8, matched: n * 6, sum: 4218 * n, min: 0, max: 4000,
        bins: [2 * n, 2 * n, n, n] }),
    });
    const groups = n * 32;
    inputs.push({
      label: "rgba-" + size, path: "/rgba", status: 200, body: Buffer.alloc(groups * 16, pixels),
      expected: JSON.stringify({ pixels: 4 * groups, opaque: groups, luma: 510 * groups,
        bins: Array(4).fill(groups) }),
    });
  }
  return inputs;
}
