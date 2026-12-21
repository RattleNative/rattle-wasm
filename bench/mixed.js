import { createWorker } from "../worker/fetch.js";
import grammar from "../build/grammar.wasm";
import akashi from "../build/akashi.wasm";

const rattle = new WebAssembly.Instance(grammar).exports;
export default createWorker(() => new WebAssembly.Instance(akashi, { rattle }).exports);
