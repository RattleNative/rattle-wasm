import module from "../../build/grayscale.wasm";
import { postBytes } from "../post.js";

export default postBytes(module, "grayscale::convert", ({ result, bytes }) => {
  if (!result.getUint8(0)) return new Response("Expected complete RGBA pixels.", { status: 400 });
  return new Response(bytes.slice(), { headers: { "Content-Type": "application/octet-stream" } });
});
