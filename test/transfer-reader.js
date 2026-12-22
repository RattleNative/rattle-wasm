// Model a transferring Workers BYOB read with one asynchronous turn per call.
export function transferReader(bytes) {
  let offset = 0;
  const reads = [];
  return {
    reads, canceled: false, released: false,
    getReader() { return this; },
    async readAtLeast(n, target) {
      await Promise.resolve();
      reads.push(n);
      const start = target.byteOffset;
      const count = bytes.copy(target, 0, offset, offset + n);
      offset += count;
      return { done: !count, value: new Uint8Array(target.buffer.transfer(), start, count) };
    },
    cancel() { this.canceled = true; },
    releaseLock() { this.released = true; },
  };
}
