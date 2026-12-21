import { createWorker } from "./fetch.js";
import linked from "../build/linked.wasm";

export default createWorker(() => new WebAssembly.Instance(linked).exports);
