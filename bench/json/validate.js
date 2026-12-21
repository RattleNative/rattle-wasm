// JS control for the shared corpus. Akashi has a nesting limit and rejects
// unpaired surrogate escapes that JSON.parse accepts.
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function valid(bytes) {
  try {
    JSON.parse(decoder.decode(bytes));
    return true;
  } catch {
    return false;
  }
}

function summarize(bytes) {
  let text;
  try {
    // Decode the entire batch once on normal traffic.
    text = decoder.decode(bytes);
  } catch {
    // An invalid UTF-8 record must not affect other records.
    text = null;
  }
  const input = text ?? bytes;
  const delimiter = text === null ? 10 : "\n";
  let records = 0;
  let accepted = 0;
  let firstInvalid = 0;
  for (let start = 0; start < input.length;) {
    let end = input.indexOf(delimiter, start);
    if (end < 0) end = input.length;
    records++;
    try {
      JSON.parse(text === null ? decoder.decode(bytes.subarray(start, end)) : text.slice(start, end));
      accepted++;
    } catch {
      if (!firstInvalid) firstInvalid = records;
    }
    start = end + 1;
  }
  return { records, valid: accepted, firstInvalid };
}

export const js = { capacity: 32728, valid, summarize };
