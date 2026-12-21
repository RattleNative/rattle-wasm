import module from "../../build/grayscale.wasm";
import { postBytes } from "../post.js";

export default postBytes(module, "grayscale::convert", ({ result, bytes }) => {
  if (!result.getUint8(0)) return new Response("Expected complete RGBA pixels.", { status: 400 });
  // Fetch snapshots the view synchronously before the next request can
  // overwrite shared Wasm memory. Avoid a second full-size JS allocation.
  return new Response(bytes, { headers: { "Content-Type": "application/octet-stream" } });
});
