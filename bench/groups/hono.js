import { groupRoutes, merge } from "../../examples/groups/http.js";
import { ranges, sizes } from "./limits.js";

const decoder = new TextDecoder();
function add(group, value) {
  group.count++;
  group.sum += value;
  if (value < group.min) group.min = value;
  if (value > group.max) group.max = value;
}

export function report(n, cumulative = false) {
  const bounds = ranges(n);
  const width = bounds[0][1] + 1;
  if (cumulative && (!Number.isInteger(width) || bounds.some(([lo, hi], i) => lo !== 0 || hi + 1 !== width * (i + 1)))) {
    throw new Error("Expected evenly spaced cumulative thresholds");
  }
  function reduce(bytes, totals) {
    const text = decoder.decode(bytes);
    const groups = bounds.map(([lo, hi]) => ({ lo, hi, count: 0, sum: 0, min: Infinity, max: 0 }));
    let records = 0;
    let start = 0;
    while (start < text.length) {
      let end = text.indexOf("\n", start);
      if (end < 0) end = text.length;
      records++;
      try {
        const row = JSON.parse(text.slice(start, end));
        if (row?.cached === false && Number.isInteger(row.status) && row.status >= 200 && row.status <= 299) {
          const value = row.duration_ms;
          if (Number.isInteger(value) && value >= 0 && value <= 4294967295) {
            if (cumulative) {
              if (value < width * n) add(groups[Math.floor(value / width)], value);
            } else {
              for (const group of groups) {
                if (value >= group.lo && value <= group.hi) add(group, value);
              }
            }
          }
        }
      } catch {
        // Malformed records do not contribute to any group.
      }
      start = end + 1;
    }
    for (const [i, group] of groups.entries()) {
      if (cumulative && i > 0) {
        const previous = groups[i - 1];
        group.count += previous.count;
        group.sum += previous.sum;
        group.min = Math.min(previous.min, group.min);
        group.max = Math.max(previous.max, group.max);
      }
      if (group.count) merge(totals[i], group.count, BigInt(group.sum), group.min, group.max);
    }
    return records;
  }
  return { ranges: bounds, reduce };
}

export default groupRoutes(sizes.map(n => ["g" + n, report(n)]));
