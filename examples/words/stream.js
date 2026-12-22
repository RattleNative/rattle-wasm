import { bindBytes } from "../bytes.js";

function wordByte(byte) {
  return byte !== 32 && (byte < 9 || byte > 13);
}

// Only scalar totals and one boundary bit survive between reads. Splitting
// a UTF-8 sequence is safe because every non-ASCII byte belongs to a word.
export async function countStream(body, capacity, count) {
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

  if (body) {
    let reader;
    try {
      reader = body.getReader({ mode: "byob" });
    } catch {
      // A non-byte stream may yield a chunk larger than the Wasm window.
      for await (const chunk of body) {
        for (let offset = 0; offset < chunk.length; offset += capacity) {
          add(chunk.subarray(offset, offset + capacity));
        }
      }
    }
    if (reader) {
      try {
        // A BYOB read transfers the request-owned buffer. Reuse it after
        // each synchronous count, including partial reads in standard Fetch.
        let block = new Uint8Array(capacity);
        for (;;) {
          const { value, done } = reader.readAtLeast
            ? await reader.readAtLeast(capacity, block)
            : await reader.read(block);
          if (value?.length) add(value);
          if (done || (reader.readAtLeast && value.length < capacity)) break;
          block = new Uint8Array(value.buffer);
        }
      } finally {
        reader.releaseLock();
      }
    }
  }
  return Response.json({ lines, words, bytes });
}

export function wordStreamWorker(module) {
  const { run, capacity } = bindBytes(module, "words::count");
  function count(input) {
    const { result } = run(input);
    // A single block contains fewer than 2^32 bytes.
    return { lines: result.getUint32(0, true), words: result.getUint32(8, true) };
  }
  return {
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
      return countStream(request.body, capacity, count);
    },
  };
}
