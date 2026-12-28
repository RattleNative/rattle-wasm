import module from "../../build/group-sdk/reports.wasm";
import { transportWorker } from "./transport.js";

export default transportWorker(module, ["latency", "quality"]);
