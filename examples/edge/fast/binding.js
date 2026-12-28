import { HTTPException } from "hono/http-exception";
import { readWindows } from "../../../worker/windows.js";
import { groupWindow } from "../../groups/http.js";
import { edgeRoutes } from "../routes.js";

// A larger window must preserve the per-line bound of the single-page reader.
// Find the last complete line within each original window without scanning
// every byte in JS. The caller always starts at a line boundary.
function checkLines(bytes) {
  let start = 0;
  while (start + groupWindow <= bytes.length) {
    const end = bytes.lastIndexOf(10, start + groupWindow - 1) + 1;
    if (end <= start) throw new HTTPException(413);
    start = end;
  }
}

export function fusedWorker(module, { batch = false, onCall } = {}) {
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base.value;
  const capacity = batch ? 4 * groupWindow : groupWindow;
  // Grow before taking views. Outstanding reads never borrow this memory.
  if (batch) api.memory.grow(2);
  const memory = api.memory.buffer;
  const state = new Uint32Array(memory, base, 132);
  const args = new Uint32Array(memory, base + 528, 12);
  const data = new Uint8Array(memory, base + 576, capacity);
  args.set([data.byteOffset, 0, capacity, 0, base, 0, 66, 0]);
  const run = api["akashi::edge::execute"];
  let spare;

  return edgeRoutes(null, async (c, name, compact, tenant, reads) => {
    const request = c.req.raw;
    const op = name === "gateway" ? 0 : name === "webhook" ? 1 : 2;
    const wide = batch && op === 2 && !compact;
    const mode = (op << 2) | Number(compact);
    let left = 1048576;
    let saved;

    function process(bytes, last) {
      left -= bytes.length;
      if (left < 0) throw new HTTPException(413);
      if (wide) checkLines(bytes);
      onCall?.(bytes.length, last);
      // The scratch space can belong to another request after any await. Only
      // multi-window uploads need an independent copy of the counters.
      if (saved) state.set(saved);
      else state.fill(0);
      data.set(bytes);
      args[8] = bytes.length;
      args[9] = mode | (last ? 2 : 0);
      args[10] = tenant;
      // The return slot reuses the two scalar arguments after they are read.
      run(base + 560, base + 528, base + 544, base + 560, base + 564, base + 568);
      if (!args[8]) throw new HTTPException(400);
      if (!last) {
        if (!saved) {
          saved = spare ?? new Uint32Array(state.length);
          spare = undefined;
        }
        saved.set(state);
      }
    }

    try {
      const tail = await readWindows(request.body, wide ? capacity : groupWindow, block => {
        const n = compact ? block.length - ((block[block.length - 1] >>> 7) * 4) : block.lastIndexOf(10) + 1;
        if (n) process(n === block.length ? block : block.subarray(0, n), false);
        return n;
      }, { windowsPerRead: wide ? 1 : 4, spare: reads, lengthHint: request.headers.get("Content-Length"), finalView: true });
      if (!tail) throw new HTTPException(413);
      process(tail, true);
      reads.save(tail);
      return c.body(data.slice(0, args[8]), 200, { "Content-Type": "application/json" });
    } finally {
      if (saved) spare = saved.fill(0);
    }
  });
}
