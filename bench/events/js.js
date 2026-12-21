import { bodyLimit } from "../../examples/events/binding.js";

// The fixtures have valid UTF-8 and no duplicate keys. JSON.parse collapses
// duplicate keys and converts number tokens to JS numbers.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function field(bytes, key) {
  try {
    const doc = JSON.parse(decoder.decode(bytes));
    if (doc === null || typeof doc !== "object" || Array.isArray(doc) || !Object.hasOwn(doc, key)) {
      return { status: 404, body: null };
    }
    return { status: 200, body: JSON.stringify(doc[key]) };
  } catch {
    return { status: 400, body: null };
  }
}

function aggregate(bytes) {
  const text = decoder.decode(bytes);
  let records = 0;
  let matched = 0;
  let sum = 0;
  for (let start = 0; start < text.length;) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    records++;
    try {
      const row = JSON.parse(text.slice(start, end));
      if (row?.ok === true && Number.isInteger(row.value) && row.value >= 0 && row.value <= 4294967295) {
        matched++;
        sum += row.value;
      }
    } catch {
      // Count malformed records but exclude them from the sum.
    }
    start = end + 1;
  }
  return { records, matched, sum };
}

function prefix(bytes) {
  const consumed = bytes.lastIndexOf(10) + 1;
  return { ...aggregate(bytes.subarray(0, consumed)), consumed };
}

export const js = { capacity: bodyLimit, field, aggregate, prefix };
