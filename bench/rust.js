import { createWorker } from "../worker/fetch.js";
import rust from "../build/rust.wasm";

export default createWorker(() => new WebAssembly.Instance(rust).exports);
