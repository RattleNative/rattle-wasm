// These offsets describe the Rattle x86-64 layout used by the memory backend.
const stride = 48;
// Eleven bits cover the largest group in either initial memory profile.
const countBits = 11;
const groupLimit = 1 << countBits;
const kinds = ["exact", "param", "wildcard", "segments"];
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function createRouter(module, entries, options) {
  return bindRouter(new WebAssembly.Instance(module).exports, entries, options);
}

// The caller owns the instance and must dedicate it to one route table.
export function bindRouter(api, entries, options) {
  const { result, routes, path, cursor, prepare } = bindTable(api, entries, options);
  const lookup = api["akashi::router::lookup"];
  const buffer = api.memory.buffer;
  const view = new DataView(buffer);
  // Avoid transient BigInts. IDs are safe integers, and captures must fit in memory.
  const read = at => view.getUint32(at, true) + 0x100000000 * view.getUint32(at + 4, true);
  return function match(text) {
    const size = prepare(text);
    if (size < 0) return null;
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

// Reserve a disjoint tail for handlers that also write a response body.
export function bindTable(api, entries, { indexed = false } = {}, reserved = 0) {
  const result = api.__input_base?.value ?? 65536;
  const routes = result + 24;
  const path = routes + 16;
  const table = path + 16;
  const buffer = api.memory.buffer;
  const view = new DataView(buffer);
  const write = (at, n) => view.setBigUint64(at, BigInt(n), true);
  const limit = buffer.byteLength - reserved;
  let cursor = table + stride * entries.length;
  if (cursor > limit) throw new RangeError("Route table exceeds the input page");

  // A match must consume the entire first segment of an absolute prefix.
  // Keep overlapping prefixes in registration order. An empty prefix could
  // match every path, so fall back to one unfiltered table in that case.
  let ranges;
  if (indexed && entries.length < groupLimit &&
      entries.every(([prefix]) => typeof prefix === "string" && /^\/[\x00-\x7f]*$/.test(prefix))) {
    const groups = new Map();
    for (const entry of entries) {
      const key = firstSegment(entry[0]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(entry);
    }
    if (groups.size > 1) {
      ranges = new Map();
      entries = [];
      for (const [key, group] of groups) {
        // Keep a single integer per group instead of a JS object per prefix.
        ranges.set(key, (entries.length << countBits) | group.length);
        entries.push(...group);
      }
    }
  }

  function putSlice(at, text) {
    if (typeof text !== "string") throw new TypeError("Expected a string");
    const dest = new Uint8Array(buffer, cursor, limit - cursor);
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

  const input = new Uint8Array(buffer, cursor, limit - cursor);
  write(path, cursor);
  write(path + 8, 0);
  function prepare(text) {
    if (typeof text !== "string") throw new TypeError("Expected a string");
    if (text.length > input.length) throw new RangeError("Input exceeds the input page");
    const size = encodePath(text, input);
    view.setUint32(path + 8, size, true);
    if (ranges) {
      const range = ranges.get(firstSegment(text));
      if (!range) return -1;
      view.setUint32(routes, table + (range >>> countBits) * stride, true);
      view.setUint32(routes + 8, range & (groupLimit - 1), true);
    }
    return size;
  }
  return { result, routes, path, cursor, prepare };
}

function firstSegment(text) {
  const end = text.indexOf("/", 1);
  return end < 0 ? text : text.slice(0, end);
}

// Copy short ASCII paths directly. Preserve TextEncoder behavior for Unicode.
function encodePath(text, input) {
  if (text.length <= 64) {
    let i = 0;
    while (i < text.length) {
      const byte = text.charCodeAt(i);
      if (byte > 127) break;
      input[i] = byte;
      i++;
    }
    if (i === text.length) return i;
  }
  const { read, written } = encoder.encodeInto(text, input);
  if (read !== text.length) throw new RangeError("Input exceeds the input page");
  return written;
}
