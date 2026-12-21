// Keep every byte that survives an await in request-owned storage. Wasm
// scratch is shared across requests and cannot be passed to a BYOB reader.
export async function aggregateStream(body, kernel, lengthHint) {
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

  function makeRoom() {
    // Content-Length only sizes the first allocation. Preserve every byte
    // and return to the regular line limit if the producer underestimated.
    if (block.length < size) {
      const full = new Uint8Array(size);
      full.set(block);
      block = full;
      return true;
    }
    const part = kernel.prefix(block);
    if (!part.consumed) return false;
    add(part);
    block.copyWithin(0, part.consumed);
    used -= part.consumed;
    return true;
  }

  if (body) {
    // One extra byte lets readAtLeast report EOF on an exact length.
    const length = Number(lengthHint);
    const small = Number.isInteger(length) && length > 0 && length < kernel.capacity;
    block = new Uint8Array(small ? length + 1 : size);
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
          if (done || (reader.readAtLeast && used < block.length)) break;
          if (used === block.length && !makeRoom()) {
            await reader.cancel();
            return new Response(null, { status: 413 });
          }
        }
      } else {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          for (let offset = 0; offset < value.length;) {
            const count = Math.min(block.length - used, value.length - offset);
            block.set(value.subarray(offset, offset + count), used);
            offset += count;
            used += count;
            if (used === block.length && !makeRoom()) {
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
