// The byte examples share one synchronous slice argument and up to three
// little-endian u64 result fields. The input view is reused on the next call.
export function bindBytes(module, name) {
  return createByteBinding(module)(name);
}

// Bind several exports to one instance. They must share the same cached slice
// length because every call writes to the same input descriptor.
export function createByteBinding(module) {
  return bindByteExports(new WebAssembly.Instance(module).exports);
}

// Construct once per instance. The byte kernels own the slice at offsets
// 24 through 39, even when other routes use the rest of the page.
export function bindByteExports(api) {
  const base = api.__input_base?.value ?? 65536;
  const buffer = api.memory.buffer;
  const result = new DataView(buffer, base, 24);
  const slice = new DataView(buffer, base + 24, 16);
  const input = new Uint8Array(buffer, base + 40);
  slice.setBigUint64(0, BigInt(input.byteOffset), true);
  // The input cannot exceed a wasm32 address range. Keep the high length
  // word zero and reuse the borrowed view while the request size is stable.
  slice.setBigUint64(8, 0n, true);
  let borrowed = input.subarray(0, 0);
  return name => {
    const call = api[name];
    return {
      capacity: input.length,
      run(bytes) {
        if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected bytes");
        input.set(bytes);
        if (borrowed.length !== bytes.length) {
          slice.setUint32(8, bytes.length, true);
          borrowed = input.subarray(0, bytes.length);
        }
        call(base, slice.byteOffset);
        return { result, bytes: borrowed };
      },
    };
  };
}
