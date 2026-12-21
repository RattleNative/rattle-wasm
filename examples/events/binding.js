// One instance per isolate. Result words and slice descriptors are little-endian u64.
export const keyLimit = 256;
export const bodyLimit = 32768 - 24 - 32 - keyLimit;

export function bindEvents(module) {
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base?.value ?? 65536;
  const view = new DataView(api.memory.buffer, base);
  const key = new Uint8Array(view.buffer, base + 56, keyLimit);
  const input = new Uint8Array(view.buffer, key.byteOffset + keyLimit);
  // Prefix calls reuse key scratch for four result words, a slice, and one
  // extra byte of input so a maximum-length line can include its LF.
  const block = new Uint8Array(view.buffer, input.byteOffset - 1, input.length + 1);
  const encoder = new TextEncoder();
  view.setBigUint64(24, BigInt(input.byteOffset), true);
  view.setBigUint64(40, BigInt(key.byteOffset), true);

  function prepare(bytes) {
    input.set(bytes);
    view.setUint32(32, bytes.length, true);
  }

  // Resolve exports once per route. Every pair shares this instance and
  // returns owned scalars before the next request can reuse the page.
  function schema(name) {
    const prefix = api[`akashi::${name}::prefix`];
    const aggregate = api[`akashi::${name}::aggregate`];
    if (!prefix || !aggregate) throw new Error("Unknown event schema: " + name);
    return {
      capacity: input.length,
      prefix(bytes) {
        block.set(bytes);
        // A field lookup may have overwritten both words of the slice.
        view.setBigUint64(88, BigInt(block.byteOffset), true);
        view.setBigUint64(96, BigInt(bytes.length), true);
        prefix(base + 56, base + 88);
        return {
          records: view.getUint32(56, true),
          matched: view.getUint32(64, true),
          sum: Number(view.getBigUint64(72, true)),
          consumed: view.getUint32(80, true),
        };
      },
      aggregate(bytes) {
        prepare(bytes);
        aggregate(base, base + 24);
        // Even the two-page test ABI fits fewer than 65536 rows of u32 values.
        return {
          records: view.getUint32(0, true),
          matched: view.getUint32(8, true),
          sum: Number(view.getBigUint64(16, true)),
        };
      },
    };
  }

  return {
    ...schema("events"),
    schema,
    field(bytes, name) {
      const encoded = encoder.encodeInto(name, key);
      if (encoded.read !== name.length) return { status: 400, body: null };
      view.setUint32(48, encoded.written, true);
      prepare(bytes);
      api["akashi::events::field"](base, base + 24, base + 40);
      const status = view.getUint32(0, true);
      // Take an owned copy before another request can overwrite the input.
      const body = status === 200 ? input.slice(view.getUint32(8, true), view.getUint32(16, true)) : null;
      return { status, body };
    },
  };
}
