import { ranges, sizes } from "./limits.js";

// Reuse exactly the same rows at every resolution. Each 64-byte record
// has canonical unsigned integers and unique keys for the JS comparison.
export function groupInputs(kib = 256) {
  const records = kib * 16;
  const lines = [];
  const accepted = [];
  for (let i = 0; i < records; i++) {
    const cached = i % 11 === 0;
    const status = i % 7 ? 200 : 500;
    const duration_ms = (i * 73) % 193;
    lines.push(JSON.stringify({ cached, status, duration_ms }).padEnd(63) + "\n");
    if (!cached && status === 200) accepted.push(duration_ms);
  }
  const body = lines.join("");
  return sizes.map(n => {
    const groups = ranges(n).map(([lo, hi]) => {
      const values = accepted.filter(value => lo <= value && value <= hi);
      return { lo, hi, count: values.length, sum: values.reduce((a, b) => a + b, 0),
        min: Math.min(...values), max: Math.max(...values) };
    });
    return { label: n + "-groups-" + (kib === 1024 ? "1MiB" : kib + "KiB"), path: "/g" + n,
      body, expected: JSON.stringify({ records, groups }), status: 200 };
  });
}
