import { readBody } from "./body.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const methods = ["GET", "POST", "PUT", "DELETE", "OPTIONS"];
const empty = new Uint8Array();

// Percent-encoded paths and most headers already have one byte per code unit.
function byteLength(text) {
  return /[^\x00-\x7f]/.test(text) ? encoder.encode(text).length : text.length;
}

export function createWorker(createApp) {
  let app = createApp();
  let input, output;

  // Both Wasm calls can grow memory. Refresh each view after the call that
  // provides its address. No suspension is allowed while borrowing a buffer.
  function dispatch(method, head, pathSize, querySize, fieldSize, body) {
    const headSize = pathSize + querySize + fieldSize;
    const offset = app.prepare(headSize + body.length);
    if (input?.buffer !== app.memory.buffer || input.byteOffset !== offset) {
      input = new Uint8Array(app.memory.buffer, offset);
    }
    encoder.encodeInto(head, input);
    input.set(body, headSize);

    const ptr = app.dispatch(method, pathSize, querySize, fieldSize);
    const memory = app.memory.buffer;
    if (output?.buffer !== memory) output = new DataView(memory);
    const status = output.getUint32(ptr, true);
    const size = output.getUint32(ptr + 4, true);
    const length = output.getUint32(ptr + 8, true);
    const result = status === 204 || status === 205 || status === 304
      ? null
      : new Uint8Array(memory, ptr + 12 + size, length).slice();
    const response = new Response(result, { status });
    const pairs = decoder.decode(new Uint8Array(memory, ptr + 12, size)).split("\0");
    for (let i = 0; i < pairs.length - 1; i += 2) response.headers.append(pairs[i], pairs[i + 1]);
    return response;
  }

  return {
    async fetch(request) {
      const method = methods.indexOf(request.method);
      if (method === -1) {
        return new Response(null, { status: 405, headers: { Allow: methods.join(", ") } });
      }
      const url = new URL(request.url);
      const path = url.pathname;
      const query = url.search.slice(1);
      const pathSize = byteLength(path);
      const querySize = byteLength(query);
      if (pathSize + querySize > 8192) return new Response(null, { status: 414 });
      let fields = "";
      for (const [name, value] of request.headers) fields += name + ": " + value + "\r\n";
      fields += "\r\n";
      const fieldSize = byteLength(fields);
      if (fieldSize > 32768) return new Response(null, { status: 431 });
      const body = request.body ? await readBody(request) : empty;
      if (!body) return new Response(null, { status: 413 });
      try {
        return dispatch(method, path + query + fields, pathSize, querySize, fieldSize, body);
      } catch (error) {
        // A trap can leave Rust state (including RefCell borrows) inconsistent.
        app = createApp();
        input = output = undefined;
        console.error("Wasm dispatch failed", error);
        return new Response(null, { status: 500 });
      }
    },
  };
}
