import module from "../../build/groups-phases.wasm";
import { phaseWorker } from "./probe.js";

export default phaseWorker(module);
