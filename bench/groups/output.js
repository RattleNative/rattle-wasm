import module from "../../build/groups-output.wasm";
import { compactWorker } from "../../examples/groups/compact.js";
import { sizes } from "./limits.js";

export default compactWorker(module, sizes.map(n => "g" + n));
