// The byte examples share one synchronous slice argument and up to three
// little-endian u64 result fields. The input view is reused on the next call.
export function bindBytes(module, name) {
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base?.value ?? 65536;
  const buffer = api.memory.buffer;
  const result = new DataView(buffer, base, 24);
  const slice = new DataView(buffer, base + 24, 16);
  const input = new Uint8Array(buffer, base + 40);
  slice.setBigUint64(0, BigInt(input.byteOffset), true);
  return {
    capacity: input.length,
    run(bytes) {
      if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected bytes");
      input.set(bytes);
      slice.setBigUint64(8, BigInt(bytes.length), true);
      api[name](base, slice.byteOffset);
      return { result, bytes: input.subarray(0, bytes.length) };
    },
  };
}
