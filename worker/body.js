const bodyLimit = 65536;

// Stop at the limit even when the client omits Content-Length.
export async function readBody(request) {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  let buffer;
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return buffer?.subarray(0, length) ?? new Uint8Array();
      if (value.byteLength > bodyLimit - length) {
        await reader.cancel();
        return null;
      }
      if (!value.byteLength) continue;
      if (!buffer) {
        // The common one-chunk body needs no staging allocation.
        buffer = value;
      } else {
        if (length + value.byteLength > buffer.byteLength) {
          const capacity = Math.min(bodyLimit, Math.max(2 * length, length + value.byteLength));
          const next = new Uint8Array(capacity);
          next.set(buffer.subarray(0, length));
          buffer = next;
        }
        buffer.set(value, length);
      }
      length += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}
