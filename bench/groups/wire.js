import { HTTPException } from "hono/http-exception";
import { groupWindow, readGroupRows } from "../../examples/groups/http.js";
import { readWindows } from "../../worker/windows.js";

export const wireCases = [
  { name: "auto16", label: "jsonl", type: "application/x-ndjson" },
  { name: "auto16", label: "gzip", type: "application/gzip" },
  { name: "binary", label: "binary", type: "application/octet-stream" },
];

async function inflate(body, consume) {
  if (!body) throw new HTTPException(400);
  let left = 1024 * 1024;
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

// caseWorker checks that the label matches the route before dispatch.
export async function readWire(request, consume, spare) {
  const label = new URL(request.url).searchParams.get("case");
  if (label === "jsonl") return readGroupRows(request, consume, spare);
  if (label === "gzip") return inflate(request.body, consume);

  // Each full window is a multiple of eight, even when reads split a row.
  const tail = await readWindows(request.body, groupWindow, block => {
    consume(block);
    return block.length;
  }, { windowsPerRead: 4, spare, lengthHint: request.headers.get("Content-Length") });
  if (tail.length % 8) throw new HTTPException(400);
  if (tail.length) consume(tail);
  spare.save(tail);
  return true;
}
