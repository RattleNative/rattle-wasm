// Each full window belongs to this request. The synchronous consumer returns
// the number of bytes it accepted. Zero rejects the upload. Return the final
// partial window at EOF so each application can validate its own framing.
export async function readWindows(body, size, consume, { lengthHint, byob = true, windowsPerRead = 1 } = {}) {
  if (!Number.isSafeInteger(size) || size < 1) throw new RangeError("Invalid window size");
  if (!Number.isSafeInteger(windowsPerRead) || windowsPerRead < 1 || !Number.isSafeInteger(size * windowsPerRead)) {
    throw new RangeError("Invalid windows per read");
  }
  if (!body) return new Uint8Array();
  const length = Number(lengthHint);
  let block;
  let used = 0;

  function advance() {
    // A length hint only sizes the first allocation. Grow once on overflow.
    if (block.length < size) {
      const full = new Uint8Array(size);
      full.set(block);
      block = full;
      return true;
    }
    // Keep the kernel's input limit independent of the transport buffer.
    // Drain a short final read too. Move the unfinished suffix only once.
    let start = 0;
    while (used - start >= size) {
      const n = consume(block.length === size ? block : block.subarray(start, start + size));
      if (n === 0) return false;
      if (!Number.isInteger(n) || n < 0 || n > size) throw new RangeError("Invalid consumed length");
      start += n;
    }
    if (used > start) block.copyWithin(0, start, used);
    used -= start;
    return true;
  }

  let reader;
  if (byob) {
    try {
      reader = body.getReader({ mode: "byob" });
    } catch {
      // Application-created streams can be non-byte streams.
      byob = false;
    }
  }
  if (!byob) reader = body.getReader();
  try {
    // Only readAtLeast can fill a larger target in one awaited read.
    const capacity = byob && reader.readAtLeast ? size * windowsPerRead : size;
    const small = Number.isInteger(length) && length > 0 && length < capacity - 1;
    block = new Uint8Array(small ? length + 1 : capacity);
    reading: for (;;) {
      if (byob) {
        // BYOB transfers the entire buffer, including any unfinished record.
        // Never offer the isolate's shared Wasm scratch to an async read.
        const target = block.subarray(used);
        const requested = target.length;
        const { value, done } = reader.readAtLeast
          ? await reader.readAtLeast(requested, target)
          : await reader.read(target);
        if (!value) return used ? block.subarray(0, used) : new Uint8Array();
        block = new Uint8Array(value.buffer);
        used += value.length;
        // Only Workers' readAtLeast treats a short read as EOF.
        if ((used === block.length || used >= size) && !advance()) break;
        if (done || (reader.readAtLeast && value.length < requested)) return block.subarray(0, used);
      } else {
        const { value, done } = await reader.read();
        if (done) return block.subarray(0, used);
        for (let offset = 0; offset < value.length;) {
          const count = Math.min(block.length - used, value.length - offset);
          block.set(value.subarray(offset, offset + count), used);
          offset += count;
          used += count;
          if (used === block.length && !advance()) break reading;
        }
      }
    }
    await reader.cancel();
    return null;
  } finally {
    reader.releaseLock();
  }
}
