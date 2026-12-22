import module from "../../build/grouped-output.wasm";
import { compactWorker } from "./compact.js";

export default compactWorker(module, ["latency"]);
