import { bodyLimit } from "../../examples/events/binding.js";

// Benchmark fixtures have unique keys, valid UTF-8, and canonical integer tokens.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function aggregate(bytes) {
  const text = decoder.decode(bytes);
  let records = 0;
  let matched = 0;
  let sum = 0;
  let min = null;
  let max = null;
  for (let start = 0; start < text.length;) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    records++;
    try {
      const row = JSON.parse(text.slice(start, end));
      if (row?.cached === false && Number.isInteger(row.status) && row.status >= 200 && row.status <= 299) {
        const value = row.duration_ms;
        if (Number.isInteger(value) && value >= 0 && value <= 4294967295) {
          sum += value;
          if (!matched || value < min) min = value;
          if (!matched || value > max) max = value;
          matched++;
        }
      }
    } catch {
      // Malformed rows still count toward the record total.
    }
    start = end + 1;
  }
  return { records, matched, count: matched, sum, min, max };
}

function prefix(bytes) {
  const consumed = bytes.lastIndexOf(10) + 1;
  return { ...aggregate(bytes.subarray(0, consumed)), consumed };
}

export const stats = { operation: "stats", capacity: bodyLimit, aggregate, prefix };
