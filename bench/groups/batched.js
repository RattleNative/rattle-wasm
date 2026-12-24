import module from "../../build/groups-batched.wasm";
import { orderedWorker } from "./ordered-probe.js";
import { cases } from "./batched-cases.js";

export default orderedWorker(module, cases);
