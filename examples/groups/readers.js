import { HTTPException } from "hono/http-exception";
import { groupWindow } from "./http.js";
import { readWindows } from "../../worker/windows.js";

export async function inflate(body, consume, limit = 1024 * 1024) {
  if (!body) throw new HTTPException(400);
  let left = limit;
  let reducing = false;
  let tail;
  try {
    tail = await readWindows(body.pipeThrough(new DecompressionStream("gzip")), groupWindow, block => {
      const n = block.lastIndexOf(10) + 1;
      if (!n || n > left) return 0;
      left -= n;
      reducing = true;
      consume(block.subarray(0, n));
      reducing = false;
      return n;
    }, { byob: false });
  } catch (error) {
    if (reducing) throw error;
    throw new HTTPException(400, { cause: error });
  }
  if (!tail || tail.length > left) return false;
  if (tail.length) consume(tail);
  return true;
}

// One medium or large upload can borrow the full four-window buffer.
// Concurrent uploads retain the default length-based sizing. Release the
// reservation even after a transferred buffer is lost to a failed read.
export function pooledReader() {
  let busy = false;
  return async (request, consume, spare) => {
    const length = Number(request.headers.get("Content-Length"));
    const reserve = !busy && Number.isSafeInteger(length) && length >= 2 * groupWindow;
    if (!reserve) return readBinary(request, consume, undefined, true, length, true);
    busy = true;
    try {
      return await readBinary(request, consume, spare, true, null, true);
    } finally {
      busy = false;
    }
  };
}

export async function readBinary(request, consume, spare, compact = true,
  lengthHint = request.headers.get("Content-Length"), finalView = false) {
  // Only an extended header can have bit 31 set. Carry it to the next
  // window without scanning each record in JS before the Wasm reduction.
  const tail = await readWindows(request.body, groupWindow, block => {
    if (compact && (block[block.length - 1] & 128)) {
      consume(block.subarray(0, -4));
      return block.length - 4;
    }
    consume(block);
    return block.length;
  }, { windowsPerRead: 4, spare, lengthHint, finalView });
  if (tail.length % (compact ? 4 : 8)) throw new HTTPException(400);
  if (tail.length) consume(tail);
  spare?.save(tail);
  return true;
}
