import { distributionRoutes } from "../../examples/distribution/http.js";

// The comparison inputs use unique keys and canonical unsigned integers.
const decoder = new TextDecoder();
function latency(bytes) {
  const text = decoder.decode(bytes);
  const bins = [0, 0, 0, 0];
  let records = 0;
  let matched = 0;
  let sum = 0;
  let min = 0;
  let max = 0;
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    records++;
    try {
      const row = JSON.parse(text.slice(start, end));
      if (row?.cached === false && Number.isInteger(row.status) && row.status >= 200 && row.status <= 299) {
        const n = row.duration_ms;
        if (Number.isInteger(n) && n >= 0 && n <= 4294967295) {
          if (!matched || n < min) min = n;
          if (n > max) max = n;
          matched++;
          sum += n;
          bins[n < 10 ? 0 : n < 100 ? 1 : n < 1000 ? 2 : 3]++;
        }
      }
    } catch {
      // Invalid rows count toward records only.
    }
    start = end + 1;
  }
  return [records, matched, sum, min, max, ...bins];
}

function rgba(bytes) {
  const words = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bins = [0, 0, 0, 0];
  let opaque = 0;
  let luma = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    const pixel = words.getUint32(i, true);
    const rb = Math.imul(pixel & 0xff00ff, (77 << 16) | 29);
    const g = Math.imul(pixel & 0xff00, 150 << 8);
    const y = (rb + g + (128 << 16)) >>> 24;
    luma += y;
    opaque += ((pixel >>> 24) + 1) >>> 8;
    bins[y >>> 6]++;
  }
  return [bytes.length / 4, opaque, luma, ...bins];
}

export default distributionRoutes(latency, rgba);
