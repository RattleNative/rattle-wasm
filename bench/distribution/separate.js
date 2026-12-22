import module from "../../build/fused-separate-hybrid.wasm";
import { distributionWorker } from "../../examples/distribution/http.js";

export default distributionWorker(module);
