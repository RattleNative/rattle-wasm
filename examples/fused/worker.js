import module from "../../build/fused-hybrid.wasm";
import { fusedWorker } from "./http.js";

export default fusedWorker(module);
