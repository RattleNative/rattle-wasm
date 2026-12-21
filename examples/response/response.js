import { bindTable } from "../router/router.js";

// A canonical HTTP pathname is percent-encoded. Leave room for 16 ID digits,
// the 20 bytes of JSON framing, and alignment of the output descriptor.
const capacity = 8192 + 40;

export function bindResponse(api, entries, options) {
  const buffer = api.memory.buffer;
  const body = buffer.byteLength - capacity;
  const out = body - 16;
  const { result, routes, path, cursor, prepare } = bindTable(api, entries, options, capacity + 16);
  if (out - cursor < 8192) throw new RangeError("Route table leaves less than 8 KiB for paths");
  const view = new DataView(buffer);
  view.setBigUint64(out, BigInt(body), true);
  view.setBigUint64(out + 8, BigInt(capacity), true);
  const respond = api["akashi::reply::respond"];
  const read = at => view.getUint32(at, true) + 0x100000000 * view.getUint32(at + 4, true);
  return text => {
    if (prepare(text) < 0) return new Response(null, { status: 404 });
    respond(result, routes, path, out);
    const status = read(result);
    const media = read(result + 8);
    const length = read(result + 16);
    if (media === 0 && length === 0) return new Response(null, { status });
    if (media !== 1 || length > capacity) throw new RangeError("Invalid Rattle response");
    // Fetch snapshots the body synchronously before the next lookup runs.
    const bytes = new Uint8Array(buffer, body, length);
    const response = status === 200 ? new Response(bytes) : new Response(bytes, { status });
    response.headers.set("Content-Type", "application/json");
    return response;
  };
}
