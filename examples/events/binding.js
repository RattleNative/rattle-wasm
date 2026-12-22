// One instance per isolate. Result words and slice descriptors are little-endian u64.
export const keyLimit = 256;
export const bodyLimit = 32768 - 24 - 32 - keyLimit;

export function bindEvents(module) {
  const { schema, field } = bindings(new WebAssembly.Instance(module).exports, "akashi");
  return { ...schema("events"), schema, field };
}

// A single report needs no field-selection or default event exports.
export function bindReport(module, name, namespace = "akashi") {
  return bindings(new WebAssembly.Instance(module).exports, namespace).schema(name);
}

// Other kernels may use offsets 24 through 39 for their cached descriptor.
// Only expose the report API when sharing the byte input region.
export function bindSharedReport(api, name) {
  return bindings(api, "akashi", true).schema(name);
}

function bindings(api, namespace, shared = false) {
  const base = api.__input_base?.value ?? 65536;
  const view = new DataView(api.memory.buffer, base);
  const key = new Uint8Array(view.buffer, base + 56, keyLimit);
  const input = new Uint8Array(view.buffer, key.byteOffset + keyLimit);
  // Prefix calls reuse key scratch for up to six result words, a slice, and one
  // extra byte of input so a maximum-length line can include its LF.
  const block = new Uint8Array(view.buffer, input.byteOffset - 1, input.length + 1);
  const encoder = new TextEncoder();
  if (!shared) {
    view.setBigUint64(24, BigInt(input.byteOffset), true);
    view.setBigUint64(40, BigInt(key.byteOffset), true);
  }

  // Byte inputs and field lookups can overwrite both words at offset 104.
  // Rebuild this slice immediately before every call that uses it.
  function scratchSlice(area, bytes) {
    area.set(bytes);
    view.setBigUint64(104, BigInt(area.byteOffset), true);
    view.setBigUint64(112, BigInt(bytes.length), true);
  }

  function prepare(bytes) {
    input.set(bytes);
    view.setUint32(32, bytes.length, true);
  }

  // Resolve exports once per route. Every pair shares this instance and
  // returns owned scalars before the next request can reuse the page.
  function schema(name) {
    const prefix = api[`${namespace}::${name}::prefix`];
    const aggregate = api[`${namespace}::${name}::aggregate`];
    if (!prefix || !aggregate) throw new Error("Unknown event schema: " + name);
    // Original sum-only modules have no operation export.
    const describe = api[`${namespace}::${name}::operation`];
    let operation = "sum";
    if (describe) {
      describe(base);
      operation = ["sum", "count", "min", "max", "stats"][view.getUint32(0, true)];
      if (!operation) throw new Error("Unknown aggregation for " + name);
    }

    // A five-word stats result would overwrite the input descriptor at 24.
    // Reuse key scratch for both stats exports and put the slice after word six.
    const stats = operation === "stats";
    const output = stats ? 56 : 0;

    function result(offset) {
      const records = view.getUint32(offset, true);
      const matched = view.getUint32(offset + 8, true);
      // Even the two-page test ABI fits fewer than 65536 rows of u32 values.
      const value = Number(view.getBigUint64(offset + 16, true));
      if (operation === "sum") return { records, matched, sum: value };
      if (stats) {
        const min = matched ? view.getUint32(offset + 24, true) : null;
        const max = matched ? view.getUint32(offset + 32, true) : null;
        return { records, matched, count: matched, sum: value, min, max };
      }
      const empty = matched === 0 && operation !== "count";
      return { records, matched, [operation]: empty ? null : value };
    }

    return {
      operation,
      capacity: input.length,
      prefix(bytes) {
        scratchSlice(block, bytes);
        prefix(base + 56, base + 104);
        const part = result(56);
        part.consumed = view.getUint32(stats ? 96 : 80, true);
        return part;
      },
      aggregate(bytes) {
        if (shared) scratchSlice(input, bytes);
        else prepare(bytes);
        aggregate(base + output, base + (shared ? 104 : 24));
        return result(output);
      },
    };
  }

  return {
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
