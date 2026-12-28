import module from "../../build/edge/worker.wasm";
import { edgeWorker } from "./wasm.js";

export default edgeWorker(module);
