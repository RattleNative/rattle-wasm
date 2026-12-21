// Keep every byte that survives an await in request-owned storage. Wasm
// scratch is shared across requests and cannot be passed to a BYOB reader.
export async function aggregateStream(body, kernel) {
  const size = kernel.capacity + 1;
  let records = 0;
  let matched = 0;
  let sum = 0n;
  let carry;
  let used = 0;

  function add(part) {
    records += part.records;
    matched += part.matched;
    // A single window fits in a safe integer. A full upload can exceed it.
    sum += BigInt(part.sum);
  }

  function append(chunk) {
    let offset = 0;
    while (offset < chunk.length) {
      if (!used && chunk.length - offset >= size) {
        const part = kernel.prefix(chunk.subarray(offset, offset + size));
        if (!part.consumed) return false;
        add(part);
        offset += part.consumed;
        continue;
      }
      carry ??= new Uint8Array(size);
      const count = Math.min(size - used, chunk.length - offset);
      carry.set(chunk.subarray(offset, offset + count), used);
      offset += count;
      used += count;
      if (used === size) {
        const part = kernel.prefix(carry);
        if (!part.consumed) return false;
        add(part);
        carry.copyWithin(0, part.consumed);
        used -= part.consumed;
      }
    }
    return true;
  }

  if (body) {
    let reader;
    let buffer;
    try {
      reader = body.getReader({ mode: "byob" });
      buffer = new Uint8Array(size);
    } catch {
      // Application-created streams can be non-byte streams.
      reader = body.getReader();
    }
    try {
      for (;;) {
        // Workers can coalesce tiny network fragments into a single read.
        const { value, done } = buffer && reader.readAtLeast
          ? await reader.readAtLeast(size - used, buffer)
          : await reader.read(buffer);
        if (done) break;
        if (!append(value)) {
          await reader.cancel();
          return new Response(null, { status: 413 });
        }
        // BYOB transfers the original buffer to the returned view.
        if (buffer) buffer = new Uint8Array(value.buffer);
      }
    } finally {
      reader.releaseLock();
    }
  }

  if (used) add(kernel.aggregate(carry.subarray(0, used)));
  // Preserve the exact decimal JSON number even beyond Number.MAX_SAFE_INTEGER.
  return new Response(`{"records":${records},"matched":${matched},"sum":${sum}}`, {
    headers: { "Content-Type": "application/json" },
  });
}
