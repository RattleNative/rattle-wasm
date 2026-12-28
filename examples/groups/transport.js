import { HTTPException } from "hono/http-exception";
import { compactRoutes } from "./compact.js";
import { GroupReadSpare, readGroupRows } from "./http.js";
import { inflate, pooledReader } from "./readers.js";

// Readers can await data. Only the synchronous reducer accesses Wasm scratch.
export function transportWorker(module, names, { maxExpandedBytes = 1024 * 1024 } = {}) {
  if (!Number.isSafeInteger(maxExpandedBytes) || maxExpandedBytes < 1) {
    throw new RangeError("Invalid gzip expansion limit");
  }
  const api = new WebAssembly.Instance(module).exports;
  const records = new Uint32Array(api.memory.buffer, api.__input_base.value, 2);
  const readCompact = pooledReader();
  return compactRoutes(api, names, new GroupReadSpare(), readGroupRows, (name, text) => {
    const reduce = api["akashi::" + name + "::aggregate_compact"];
    if (!reduce) throw new TypeError("Missing compact decoder for " + name);
    const binary = {
      read: readCompact,
      aggregate(base, slice) {
        reduce(base, slice);
        // Only the invalid-frame sentinel sets the high count word.
        if (records[1]) throw new HTTPException(400);
      },
    };
    const gzip = { read: (request, consume) => inflate(request.body, consume, maxExpandedBytes), aggregate: text.aggregate };
    return request => {
      const encoding = request.headers.get("Content-Encoding");
      if (encoding && encoding.toLowerCase() !== "identity") throw new HTTPException(415);
      const type = request.headers.get("Content-Type") ?? "";
      if (/^application\/x-ndjson(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type)) return text;
      if (/^application\/gzip$/i.test(type)) return gzip;
      const match = /^application\/vnd\.rattle\.compact\.v1\s*;\s*schema\s*=\s*([a-z][a-z0-9_]*)$/i.exec(type);
      if (match && match[1] === name) return binary;
      throw new HTTPException(415);
    };
  });
}
