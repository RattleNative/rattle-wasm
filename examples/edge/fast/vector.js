import module from "../../../build/edge-fast/worker.wasm";
import { edgeWorker } from "../wasm.js";

export default edgeWorker(module);
