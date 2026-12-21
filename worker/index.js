import { readBody } from "./body.js";
import grammar from "../build/grammar.wasm";
import akashi from "../build/akashi.wasm";

const rattle = new WebAssembly.Instance(grammar).exports;
const createApp = () => new WebAssembly.Instance(akashi, { rattle }).exports;
let app = createApp();
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const methods = ["GET", "POST", "PUT", "DELETE", "OPTIONS"];
// Everything after prepare is synchronous. No other request can reuse these
// buffers until we copy the response. Wasm allocation can grow memory.
function dispatch(method, path, query, fields, body) {
  const offset = app.prepare(path.length + query.length + fields.length + body.length);
  const input = new Uint8Array(app.memory.buffer);
  let cursor = offset;
  for (const part of [path, query, fields, body]) {
    input.set(part, cursor);
    cursor += part.length;
  }
  const ptr = app.dispatch(method, path.length, query.length, fields.length);
  const memory = app.memory.buffer;
  const meta = new DataView(memory, ptr, 12);
  const status = meta.getUint32(0, true);
  const size = meta.getUint32(4, true);
  const length = meta.getUint32(8, true);
  const headers = new Headers();
  const pairs = decoder.decode(new Uint8Array(memory, ptr + 12, size)).split("\0");
  for (let i = 0; i < pairs.length - 1; i += 2) headers.append(pairs[i], pairs[i + 1]);
  const result = [204, 205, 304].includes(status)
    ? null
    : new Uint8Array(memory, ptr + 12 + size, length).slice();
  return new Response(result, { status, headers });
}

export default {
  async fetch(request) {
    const method = methods.indexOf(request.method);
    if (method === -1) {
      return new Response(null, { status: 405, headers: { Allow: methods.join(", ") } });
    }
    const url = new URL(request.url);
    const path = encoder.encode(url.pathname);
    const query = encoder.encode(url.search.slice(1));
    if (path.length + query.length > 8192) return new Response(null, { status: 414 });
    let block = "";
    for (const [name, value] of request.headers) block += name + ": " + value + "\r\n";
    const fields = encoder.encode(block + "\r\n");
    if (fields.length > 32768) return new Response(null, { status: 431 });
    const body = await readBody(request);
    if (!body) return new Response(null, { status: 413 });
    try {
      return dispatch(method, path, query, fields, body);
    } catch (error) {
      // A trap can leave Rust state (including RefCell borrows) inconsistent.
      app = createApp();
      console.error("Wasm dispatch failed", error);
      return new Response(null, { status: 500 });
    }
  },
};
