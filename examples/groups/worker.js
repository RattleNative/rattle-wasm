import module from "../../build/grouped-latency.wasm";
import { groupedWorker } from "./http.js";

export default groupedWorker(module, ["latency"]);
