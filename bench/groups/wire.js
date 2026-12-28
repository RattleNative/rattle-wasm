import { HTTPException } from "hono/http-exception";
import { readGroupRows } from "../../examples/groups/http.js";
import { inflate, readBinary } from "../../examples/groups/readers.js";
export { inflate, readBinary };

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

// caseWorker checks that the label matches the route before dispatch.
export async function readWire(request, consume, spare) {
  const label = new URL(request.url).searchParams.get("case").split("-")[0];
  if (label === "jsonl") return readGroupRows(request, consume, spare);
  if (label === "gzip") return inflate(request.body, consume);

  const compact = label === "compact" || label === "lookahead";
  return readBinary(request, consume, spare, compact);
}
