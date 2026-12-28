import { HTTPException } from "hono/http-exception";
import { groupWindow, readGroupRows } from "../../examples/groups/http.js";
import { readWindows } from "../../worker/windows.js";

const formats = [
  { name: "auto16", label: "jsonl", type: "application/x-ndjson" },
  { name: "auto16", label: "gzip", type: "application/gzip" },
  { name: "binary", label: "binary", type: "application/octet-stream" },
  { name: "compact", label: "compact", type: "application/octet-stream" },
];

export const wireCases = [...formats, ...formats.map(f => ({ ...f, label: f.label + "-long" }))];
// Distinct response lengths let Analytics separate warm-ups from timed calls.
export const allWireCases = [...wireCases, ...wireCases.map(f => ({ ...f, label: f.label + "-warm" }))];

export function checkedCompact(api, name = "compact") {
  const key = "akashi::" + name + "::aggregate";
  const result = new Uint32Array(api.memory.buffer, api.__input_base.value, 2);
  return {
    ...api,
    [key](base, descriptor) {
      api[key](base, descriptor);
      if (result[1]) throw new HTTPException(400);
    },
  };
}

export async function inflate(body, consume) {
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
  const label = new URL(request.url).searchParams.get("case").split("-")[0];
  if (label === "jsonl") return readGroupRows(request, consume, spare);
  if (label === "gzip") return inflate(request.body, consume);

  const compact = label === "compact" || label === "lookahead";
  return readBinary(request, consume, spare, compact);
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
