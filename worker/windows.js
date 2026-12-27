// Share one budget across the routes of a single Worker instance. Keep
// only a count here. Buffers and reader locks always belong to the request.
export class AdaptiveReads {
  #active = 0;

  constructor(onReadWidth) {
    this.onReadWidth = onReadWidth;
  }

  acquire(length, size) {
    if (!Number.isSafeInteger(length) || length < 2 * size || this.#active >= 2) return false;
    this.#active++;
    return true;
  }

  release() {
    this.#active--;
  }
}

// The caller must enforce the byte bound independently of Content-Length.
// A check after arrayBuffer() cannot protect against an unbounded allocation.
class BufferedBody {
  constructor(request, policy) {
    this.request = request;
    this.policy = policy;
  }
}

export class HybridReads {
  #active = 0;

  constructor({ maxBytes, boundFor, maxConcurrent = 2, onBuffered }) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 ||
        !Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1 ||
        typeof boundFor !== "function") throw new RangeError("Invalid buffering policy");
    this.maxBytes = maxBytes;
    this.boundFor = boundFor;
    this.maxConcurrent = maxConcurrent;
    this.onBuffered = onBuffered;
  }

  acquire(request) {
    const length = request.headers.get("Content-Length");
    if (!request.body || !/^[1-9][0-9]*$/.test(length)
        || Number(length) > this.maxBytes || request.headers.has("Content-Encoding")
        || request.headers.has("Transfer-Encoding")) return 0;
    const limit = this.boundFor(request);
    if (!Number.isSafeInteger(limit) || limit < Number(length) || limit > this.maxBytes) return 0;
    // The callback can synchronously start another request on this instance.
    if (this.#active >= this.maxConcurrent) return 0;
    this.#active++;
    return limit;
  }

  release() {
    this.#active--;
  }
}

export function requestBody(request, hybrid) {
  return hybrid ? new BufferedBody(request, hybrid) : request.body;
}

export function requestReadOptions(request, options) {
  const width = options?.windowsPerRead;
  if (width instanceof AdaptiveReads || width > 1) {
    return { ...options, lengthHint: request.headers.get("Content-Length") };
  }
  return options;
}

// Each full window belongs to this request. The synchronous consumer returns
// the number of bytes it accepted. Zero rejects the upload. Return the final
// partial window at EOF so each application can validate its own framing.
export async function readWindows(body, size, consume, { lengthHint, byob = true, windowsPerRead = 1, spare, finalView = false } = {}) {
  if (!Number.isSafeInteger(size) || size < 1) throw new RangeError("Invalid window size");
  const adaptive = windowsPerRead instanceof AdaptiveReads;
  if (!adaptive && (!Number.isSafeInteger(windowsPerRead) || windowsPerRead < 1
      || !Number.isSafeInteger(size * windowsPerRead))) {
    throw new RangeError("Invalid windows per read");
  }
  if (!body) return new Uint8Array();
  const length = Number(lengthHint);
  let block;
  let used = 0;

  // Both readers must honor a partial consumption, such as a JSON line
  // crossing the end of a window. Buffered input never needs compaction.
  function drain() {
    let start = 0;
    while (used - start >= size) {
      const n = consume(block.length === size ? block : block.subarray(start, start + size));
      if (n === 0) return -1;
      if (!Number.isInteger(n) || n < 0 || n > size) throw new RangeError("Invalid consumed length");
      start += n;
    }
    return start;
  }

  if (body instanceof BufferedBody) {
    const { request, policy } = body;
    const limit = policy.acquire(request);
    if (limit) {
      try {
        policy.onBuffered?.(request);
        block = new Uint8Array(await request.arrayBuffer());
        used = block.length;
        if (used > limit) return null;
        const start = drain();
        return start < 0 ? null : block.subarray(start);
      } finally {
        policy.release();
      }
    }
    body = request.body;
    if (!body) return new Uint8Array();
  }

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
    const start = drain();
    if (start < 0) return false;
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
  let wide = false;
  try {
    // Choose once before the first await. Never resize an outstanding read.
    const canBatch = byob && reader.readAtLeast;
    let width = 1;
    if (adaptive) {
      if (canBatch && windowsPerRead.acquire(length, size)) {
        wide = true;
        width = 2;
      }
      windowsPerRead.onReadWidth?.(body, width);
    } else if (canBatch) {
      width = windowsPerRead;
    }
    const capacity = size * width;
    const small = Number.isInteger(length) && length > 0 && length < capacity - 1;
    block = canBatch && !small && spare
      ? spare.take(body, capacity)
      : new Uint8Array(small ? length + 1 : capacity);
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
        const last = done || (reader.readAtLeast && value.length < requested);
        // No later read needs space at the front. Callers that accept a
        // nonzero byte offset can leave the last suffix where it arrived.
        if (finalView && last) {
          const start = drain();
          if (start < 0) break;
          return block.subarray(start, used);
        }
        if ((used === block.length || used >= size) && !advance()) break;
        if (last) return block.subarray(0, used);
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
    if (wide) windowsPerRead.release();
    reader.releaseLock();
  }
}
