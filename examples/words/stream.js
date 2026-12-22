import { readWindows, requestBody, requestReadOptions } from "../../worker/windows.js";
import { bindBytes } from "../bytes.js";

function wordByte(byte) {
  return byte !== 32 && (byte < 9 || byte > 13);
}

// Only scalar totals and one boundary bit survive between reads. Splitting
// a UTF-8 sequence is safe because every non-ASCII byte belongs to a word.
export async function countStream(body, capacity, count, options) {
  let lines = 0;
  let words = 0;
  let bytes = 0;
  let inside = false;
  function add(block) {
    const part = count(block);
    lines += part.lines;
    words += part.words;
    bytes += block.length;
    // Each call counts a nonempty leading word as a new one.
    if (inside && wordByte(block[0])) words--;
    inside = wordByte(block[block.length - 1]);
  }

  const tail = await readWindows(body, capacity, block => {
    add(block);
    return block.length;
  }, options);
  if (!tail) return new Response(null, { status: 413 });
  if (tail.length) add(tail);
  return Response.json({ lines, words, bytes });
}

export function wordStreamWorker(module, options) {
  return wordStreamHandler(bindBytes(module, "words::count"), options);
}

export function wordStreamHandler({ run, capacity }, options) {
  function count(input) {
    const { result } = run(input);
    // A single block contains fewer than 2^32 bytes.
    return { lines: result.getUint32(0, true), words: result.getUint32(8, true) };
  }
  return {
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      return countStream(requestBody(request, options?.hybrid), capacity, count, requestReadOptions(request, options));
    },
  };
}
