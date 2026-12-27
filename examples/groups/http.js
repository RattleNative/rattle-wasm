import { Hono } from "hono";
import { readWindows } from "../../worker/windows.js";

// Reserve the same space for up to 16 groups at every resolution. No input
// overlaps the result, the control's range arguments, or the slice descriptor.
export const groupWindow = 32768 - 576;

export function groupedWorker(module, names) {
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base.value;
  const view = new DataView(api.memory.buffer, base);
  const input = new Uint8Array(view.buffer, base + 576, groupWindow);
  view.setBigUint64(544, BigInt(input.byteOffset), true);
  view.setBigUint64(552, 0n, true);

  function bind(name) {
    const key = "akashi::" + name + "::";
    const aggregate = api[key + "aggregate"];
    const single = api[key + "single"];
    api[key + "ranges"](base);
    const ranges = Array.from({ length: view.getUint32(0, true) }, (_, i) =>
      [view.getUint32(8 + i * 16, true), view.getUint32(16 + i * 16, true)]);
    return {
      ranges,
      reduce(bytes, totals) {
        input.set(bytes);
        view.setUint32(552, bytes.length, true);
        if (aggregate) aggregate(base, base + 544);
        for (let i = 0; i < ranges.length; i++) {
          // The separate control reads the same slice once per range.
          if (single) {
            view.setUint32(528, ranges[i][0], true);
            view.setUint32(532, ranges[i][1], true);
            single(base, base + 544, base + 528, base + 532);
          }
          const offset = single ? 8 : 8 + i * 32;
          const count = view.getUint32(offset, true);
          if (count) merge(totals[i], count, view.getBigUint64(offset + 8, true),
            view.getUint32(offset + 16, true), view.getUint32(offset + 24, true));
        }
        return view.getUint32(0, true);
      },
    };
  }

  return groupRoutes(names.map(name => [name, bind(name)]));
}

export function merge(total, count, sum, min, max) {
  if (!total.count || min < total.min) total.min = min;
  if (!total.count || max > total.max) total.max = max;
  total.count += count;
  total.sum += sum;
}

export function groupRoutes(reports, reads, read = readGroupRows) {
  const app = new Hono();
  for (const [name, { ranges, reduce }] of reports) {
    app.post("/" + name, async c => {
      const request = c.req.raw;
      const totals = ranges.map(([lo, hi]) => ({ lo, hi, count: 0, sum: 0n, min: null, max: null }));
      let records = 0;
      const ok = await read(request, bytes => { records += reduce(bytes, totals); }, reads);
      if (!ok) return new Response(null, { status: 413 });
      // Emit exact integer tokens even when a sum exceeds Number.MAX_SAFE_INTEGER.
      const groups = totals.map(({ lo, hi, count, sum, min, max }) =>
        `{"lo":${lo},"hi":${hi},"count":${count},"sum":${sum},"min":${min},"max":${max}}`);
      return c.body(`{"records":${records},"groups":[${groups}]}`, 200, { "Content-Type": "application/json" });
    });
  }
  return app;
}

// A single slot across all group routes bounds idle memory. A BYOB read
// transfers its target, so only the final returned buffer can be saved.
export class GroupReadSpare {
  #block;

  constructor(onTake) {
    this.onTake = onTake;
  }

  take(body, capacity) {
    const block = this.#block;
    this.#block = undefined;
    this.onTake?.(body, !!block);
    return block ?? new Uint8Array(capacity);
  }

  save(tail) {
    if (!this.#block && tail.buffer.byteLength === 4 * groupWindow) {
      this.#block = new Uint8Array(tail.buffer).fill(0);
    }
  }
}

// One pool belongs to one isolate. The budget includes checked-out slots.
// Over-budget requests keep their own length-sized buffers and never wait.
export function adaptiveGroupReader({ maxBytes, onTake, read = readGroupRows }) {
  const capacity = 4 * groupWindow;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < capacity) {
    throw new RangeError("Expected a budget for at least one group buffer");
  }
  const limit = Math.floor(maxBytes / capacity);
  const idle = [];
  let active = 0;
  let peak = 0;
  let arrivals = 0;
  return async (request, consume) => {
    const length = Number(request.headers.get("Content-Length"));
    const reserve = active < limit && Number.isSafeInteger(length) && length >= 2 * groupWindow;
    const slot = reserve ? idle.pop() ?? new GroupReadSpare(onTake) : undefined;
    if (slot) active++;
    peak = Math.max(peak, active);
    // Reclaim excess slots after a quieter interval. Count arrivals so
    // cleanup needs neither a timer nor a clock that advances during CPU work.
    if (++arrivals === 16) {
      const keep = peak - active;
      if (idle.length > keep) idle.length = keep;
      peak = 0;
      arrivals = 0;
    }
    if (!slot) return read(request, consume, undefined, length);
    try {
      return await read(request, consume, slot, null);
    } finally {
      active--;
      idle.push(slot);
    }
  };
}

export async function readGroupRows(request, consume, spare, lengthHint = request.headers.get("Content-Length")) {
  const tail = await readWindows(request.body, groupWindow, block => {
    const consumed = block.lastIndexOf(10) + 1;
    if (consumed) consume(block.subarray(0, consumed));
    return consumed;
  }, { windowsPerRead: 4, spare, lengthHint });
  if (!tail) return false;
  if (tail.length) consume(tail);
  spare?.save(tail);
  return true;
}
