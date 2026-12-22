// Exercise the same three literal POST routes with two dispatch strategies.
import { bindByteExports } from "../examples/bytes.js";
import { bindSharedReport } from "../examples/events/binding.js";
import { aggregateStream } from "../examples/events/stream.js";
import { rgbaHandler } from "../examples/rgba/stream.js";
import { wordStreamHandler } from "../examples/words/stream.js";

function openReader(body, aligned) {
  if (aligned) {
    let reader;
    try {
      reader = body.getReader({ mode: "byob" });
    } catch {
      // A synthetic request can contain a non-byte stream.
      return body.getReader();
    }
    if (reader.readAtLeast) return reader;
    reader.releaseLock();
  }
  return body.getReader();
}

// Consume complete pixels directly from each read. Preserve only the bytes
// of one unfinished pixel across awaits, never a view into shared Wasm.
async function readPixels(request, kernel, mode) {
  let pixels = 0;
  let opaque = 0;
  let luma = 0;
  let used = 0;
  const carry = new Uint8Array(4);
  function add(bytes) {
    const { result } = kernel.run(bytes);
    pixels += result.getUint32(0, true);
    opaque += result.getUint32(8, true);
    luma += result.getUint32(16, true);
  }
  function consume(value) {
    let start = 0;
    if (used) {
      start = Math.min(4 - used, value.length);
      carry.set(value.subarray(0, start), used);
      used += start;
      if (used === 4) {
        add(carry);
        used = 0;
      }
    }
    while (value.length - start >= 4) {
      const size = Math.min(value.length - start, kernel.capacity);
      const end = start + size - size % 4;
      add(start === 0 && end === value.length ? value : value.subarray(start, end));
      start = end;
    }
    if (start < value.length) {
      carry.set(value.subarray(start));
      used = value.length - start;
    }
  }

  if (mode === "buffer") {
    // Local control with fixed-size fixtures only. This retains the entire upload.
    consume(new Uint8Array(await request.arrayBuffer()));
  } else if (request.body) {
    const reader = openReader(request.body, mode === "aligned");
    try {
      // A spare pixel makes the eighth read short for a 1 MiB upload.
      const limit = 128 * 1024 + 4;
      const length = Number(request.headers.get("Content-Length"));
      let target = reader.readAtLeast ? new Uint8Array(Number.isSafeInteger(length) && length > 0
        && length < limit ? length + 1 : limit) : null;
      for (;;) {
        const requested = target?.length;
        const { value, done } = target ? await reader.readAtLeast(requested, target) : await reader.read();
        if (!value) break;
        consume(value);
        if (done || (target && value.length < requested)) break;
        if (target) target = requested === limit ? value : new Uint8Array(limit);
      }
    } finally {
      reader.releaseLock();
    }
  }
  if (used) return new Response("Expected complete RGBA pixels.", { status: 400 });
  return Response.json({ pixels, opaque, luma });
}

export function imageHandler(kernel, mode) {
  if (mode === "default" || mode === "byob") {
    return rgbaHandler(kernel, { windowsPerRead: 4, byob: mode === "byob" });
  }
  if (!["chunks", "aligned", "buffer"].includes(mode)) throw new Error("Unknown image reader");
  return { fetch: request => readPixels(request, kernel, mode) };
}

export function transportWorker(module, router, mode) {
  const api = new WebAssembly.Instance(module).exports;
  const bind = bindByteExports(api);
  const report = bindSharedReport(api, "latency");
  const text = wordStreamHandler(bind("akashi::words::count"), { windowsPerRead: 4 });
  const image = imageHandler(bind("akashi::rgba::summary"), mode);
  return router(report, text, image, true, 4);
}

export function directRoutes(report, text, image, byob, windowsPerRead) {
  return {
    fetch(request) {
      if (request.method === "POST") {
        switch (new URL(request.url).pathname) {
          case "/rgba": return image.fetch(request);
          case "/words": return text.fetch(request);
          case "/http/latency":
            return aggregateStream(request.body, report, request.headers.get("Content-Length"), byob, windowsPerRead);
        }
      }
      return new Response("404 Not Found", { status: 404 });
    },
  };
}
