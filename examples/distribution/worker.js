import module from "../../build/fused-distribution-hybrid.wasm";
import { distributionWorker } from "./http.js";

export default distributionWorker(module);
