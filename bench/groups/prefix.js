import module from "../../build/groups-prefix.wasm";
import { prefixWorker } from "./prefix-probe.js";

export default prefixWorker(module);
