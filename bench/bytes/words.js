import { post } from "./post.js";

export default post(32728, input => {
  let lines = 0;
  let words = 0;
  let inside = false;
  for (let i = 0; i < input.length; i++) {
    const byte = input[i];
    if (byte === 10) lines++;
    const next = byte !== 32 && (byte < 9 || byte > 13);
    if (next && !inside) words++;
    inside = next;
  }
  return Response.json({ lines, words, bytes: input.length });
});
