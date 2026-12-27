import module from "../../build/groups-wire.wasm";
import { compactRoutes } from "../../examples/groups/compact.js";
import { GroupReadSpare } from "../../examples/groups/http.js";
import { caseWorker } from "./ordered-probe.js";
import { readWire, allWireCases, checkedCompact } from "./wire.js";

const api = new WebAssembly.Instance(module).exports;
export default caseWorker(compactRoutes(checkedCompact(api), ["auto16", "binary", "compact"], new GroupReadSpare(), readWire), allWireCases);
