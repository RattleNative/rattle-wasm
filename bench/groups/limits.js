// Nested thresholds model cumulative service-level objectives. The same
// 0..159 ms span is covered at every resolution.
export const sizes = [2, 4, 8, 16];

export function ranges(n) {
  return Array.from({ length: n }, (_, i) => [0, (i + 1) * 160 / n - 1]);
}
