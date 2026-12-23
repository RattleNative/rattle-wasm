import module from "../../build/groups-ordered.wasm";
import { orderedWorker } from "./ordered-probe.js";

export default orderedWorker(module);
