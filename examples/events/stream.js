// Keep every byte that survives an await in request-owned storage. Wasm
// scratch is shared across requests and cannot be passed to a BYOB reader.
export async function aggregateStream(body, kernel) {
  const size = kernel.capacity + 1;
  let records = 0;
  let matched = 0;
  const operation = kernel.operation ?? "sum";
  const stats = operation === "stats";
  let sum = 0n;
  let min = null;
  let max = null;
  let block;
  let used = 0;

  function add(part) {
    records += part.records;
    matched += part.matched;
    // A single window fits in a safe integer. A full upload can exceed it.
    if (stats || operation === "sum") sum += BigInt(part.sum);
    if (!part.matched) return;
    if ((stats || operation === "min") && (min === null || part.min < min)) min = part.min;
    if ((stats || operation === "max") && (max === null || part.max > max)) max = part.max;
  }

  function consume() {
    const part = kernel.prefix(block);
    if (!part.consumed) return false;
    add(part);
    block.copyWithin(0, part.consumed);
    used -= part.consumed;
    return true;
  }

  if (body) {
    block = new Uint8Array(size);
    let reader;
    let byob = true;
    try {
      reader = body.getReader({ mode: "byob" });
    } catch {
      // Application-created streams can be non-byte streams.
      reader = body.getReader();
      byob = false;
    }
    try {
      if (byob) {
        for (;;) {
          // Fill only the space after the unfinished line. BYOB transfers
          // the entire buffer, including that line, to the returned view.
          const target = block.subarray(used);
          const { value, done } = reader.readAtLeast
            ? await reader.readAtLeast(target.length, target)
            : await reader.read(target);
          block = new Uint8Array(value.buffer);
          used += value.length;
          // A short readAtLeast means EOF, even when done is still false.
          if (done || (reader.readAtLeast && used < size)) break;
          if (used === size && !consume()) {
            await reader.cancel();
            return new Response(null, { status: 413 });
          }
        }
      } else {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          for (let offset = 0; offset < value.length;) {
            const count = Math.min(size - used, value.length - offset);
            block.set(value.subarray(offset, offset + count), used);
            offset += count;
            used += count;
            if (used === size && !consume()) {
              await reader.cancel();
              return new Response(null, { status: 413 });
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  if (used) add(kernel.aggregate(block.subarray(0, used)));
  // Preserve the exact decimal JSON number even beyond Number.MAX_SAFE_INTEGER.
  const result = stats
    ? `"count":${matched},"sum":${sum},"min":${min},"max":${max}`
    : `"${operation}":${({ sum, count: matched, min, max })[operation]}`;
  return new Response(`{"records":${records},"matched":${matched},${result}}`, {
    headers: { "Content-Type": "application/json" },
  });
}
