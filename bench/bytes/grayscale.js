import { post } from "./post.js";

export default post(65496, bytes => {
  if (bytes.length % 4) return new Response("Expected complete RGBA pixels.", { status: 400 });
  for (let i = 0; i < bytes.length; i += 4) {
    const y = (77 * bytes[i] + 150 * bytes[i + 1] + 29 * bytes[i + 2] + 128) >> 8;
    bytes[i] = bytes[i + 1] = bytes[i + 2] = y;
  }
  return new Response(bytes, { headers: { "Content-Type": "application/octet-stream" } });
});
