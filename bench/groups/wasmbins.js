import module from "../../build/groups-isolated.wasm";
import { compactWorker } from "../../examples/groups/compact.js";

export default compactWorker(module, ["auto8", "auto16"], { reuseReads: true });
