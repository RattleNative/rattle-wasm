// These offsets describe the Rattle x86-64 layout used by the memory backend.
// Reserve page zero for the module and reuse page one for synchronous lookups.
const result = 65536;
const routes = result + 24;
const path = routes + 16;
const table = path + 16;
const stride = 48;
const kinds = ["exact", "param", "wildcard", "segments"];
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function createRouter(module, entries) {
  return bindRouter(new WebAssembly.Instance(module).exports, entries);
}

// The caller owns the instance and must dedicate it to one route table.
export function bindRouter(api, entries) {
  const lookup = api["akashi::router::lookup"];
  const buffer = api.memory.buffer;
  const view = new DataView(buffer);
  const write = (at, n) => view.setBigUint64(at, BigInt(n), true);
  const read = at => Number(view.getBigUint64(at, true));
  let cursor = table + stride * entries.length;
  if (cursor > buffer.byteLength) throw new RangeError("Route table exceeds the input page");

  function putSlice(at, text) {
    if (typeof text !== "string") throw new TypeError("Expected a string");
    const dest = new Uint8Array(buffer, cursor);
    const { read, written } = encoder.encodeInto(text, dest);
    if (read !== text.length) throw new RangeError("Input exceeds the input page");
    write(at, cursor);
    write(at + 8, written);
    return written;
  }

  write(routes, table);
  write(routes + 8, entries.length);
  for (const [i, [prefix, kind, id, pattern]] of entries.entries()) {
    const at = table + i * stride;
    const tag = kinds.indexOf(kind);
    if (tag < 0 || !Number.isSafeInteger(id) || id < 0) throw new TypeError("Invalid route");
    cursor += putSlice(at, prefix);
    write(at + 16, tag);
    if (kind === "segments") cursor += putSlice(at + 24, pattern);
    write(at + 40, id);
  }

  const input = new Uint8Array(buffer, cursor);
  write(path, cursor);
  write(path + 8, 0);
  return function match(text) {
    if (typeof text !== "string") throw new TypeError("Expected a string");
    const { read: consumed, written: size } = encoder.encodeInto(text, input);
    if (consumed !== text.length) throw new RangeError("Input exceeds the input page");
    view.setUint32(path + 8, size, true);
    lookup(result, routes, path);
    // The null pointer niche encodes None. Other fields are undefined on a miss.
    const ptr = read(result + 8);
    if (ptr === 0) return null;
    const length = read(result + 16);
    if (ptr < cursor || ptr + length > cursor + size) throw new Error("Capture outside request");
    // UTF-8 byte offsets equal JS string offsets for ASCII paths.
    const offset = ptr - cursor;
    const capture = size === text.length
      ? text.slice(offset, offset + length)
      : decoder.decode(new Uint8Array(buffer, ptr, length));
    return { id: read(result), capture };
  };
}
