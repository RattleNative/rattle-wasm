import { readWindows } from "../../worker/windows.js";

export async function aggregateStream(body, kernel, lengthHint, byob, windowsPerRead) {
  const size = kernel.capacity + 1;
  let records = 0;
  let matched = 0;
  const operation = kernel.operation ?? "sum";
  const stats = operation === "stats";
  let sum = 0n;
  let min = null;
  let max = null;

  function add(part) {
    records += part.records;
    matched += part.matched;
    // A single window fits in a safe integer. A full upload can exceed it.
    if (stats || operation === "sum") sum += BigInt(part.sum);
    if (!part.matched) return;
    if ((stats || operation === "min") && (min === null || part.min < min)) min = part.min;
    if ((stats || operation === "max") && (max === null || part.max > max)) max = part.max;
  }

  const tail = await readWindows(body, size, block => {
    const part = kernel.prefix(block);
    if (part.consumed) add(part);
    return part.consumed;
  }, { lengthHint, byob, windowsPerRead });
  if (!tail) return new Response(null, { status: 413 });
  if (tail.length) add(kernel.aggregate(tail));
  // Preserve the exact decimal JSON number even beyond Number.MAX_SAFE_INTEGER.
  const result = stats
    ? `"count":${matched},"sum":${sum},"min":${min},"max":${max}`
    : `"${operation}":${({ sum, count: matched, min, max })[operation]}`;
  return new Response(`{"records":${records},"matched":${matched},${result}}`, {
    headers: { "Content-Type": "application/json" },
  });
}
