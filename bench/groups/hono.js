import { groupRoutes, merge } from "../../examples/groups/http.js";
import { ranges, sizes } from "./limits.js";

const decoder = new TextDecoder();
export function report(n) {
  const bounds = ranges(n);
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
            for (const group of groups) {
              if (value < group.lo || value > group.hi) continue;
              group.count++;
              group.sum += value;
              if (value < group.min) group.min = value;
              if (value > group.max) group.max = value;
            }
          }
        }
      } catch {
        // Malformed records do not contribute to any group.
      }
      start = end + 1;
    }
    for (const [i, group] of groups.entries()) {
      if (group.count) merge(totals[i], group.count, BigInt(group.sum), group.min, group.max);
    }
    return records;
  }
  return { ranges: bounds, reduce };
}

export default groupRoutes(sizes.map(n => ["g" + n, report(n)]));
