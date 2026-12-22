import { bindBytes } from "../bytes.js";
import { readWindows, requestBody, requestReadOptions } from "../../worker/windows.js";

// Each full block ends on a pixel boundary. A truncated last pixel
// invalidates the entire request, even after complete windows.
export async function summarizeStream(body, capacity, summarize, options) {
  let pixels = 0;
  let opaque = 0;
  let luma = 0;
  function add(block) {
    const part = summarize(block);
    pixels += part.pixels;
    opaque += part.opaque;
    luma += part.luma;
    return block.length;
  }
  const tail = await readWindows(body, capacity - capacity % 4, add, options);
  if (!tail) return new Response(null, { status: 413 });
  if (tail.length % 4) return new Response("Expected complete RGBA pixels.", { status: 400 });
  if (tail.length) add(tail);
  return Response.json({ pixels, opaque, luma });
}

export function rgbaWorker(module, options) {
  return rgbaHandler(bindBytes(module, "rgba::summary"), options);
}

export function rgbaHandler({ run, capacity }, options) {
  function summarize(input) {
    const { result } = run(input);
    return { pixels: result.getUint32(0, true), opaque: result.getUint32(8, true), luma: result.getUint32(16, true) };
  }
  return {
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      return summarizeStream(requestBody(request, options?.hybrid), capacity, summarize, requestReadOptions(request, options));
    },
  };
}
