import module from "../../../build/edge-fast/worker.wasm";
import { fusedWorker } from "./binding.js";

export default fusedWorker(module);
