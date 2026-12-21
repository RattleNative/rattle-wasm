import module from "../../build/words.wasm";
import { postBytes } from "../post.js";

export default postBytes(module, "words::count", ({ result }) => Response.json({
  lines: Number(result.getBigUint64(0, true)),
  words: Number(result.getBigUint64(8, true)),
  bytes: Number(result.getBigUint64(16, true)),
}));
