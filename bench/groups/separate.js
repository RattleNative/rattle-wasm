import module from "../../build/groups-separate.wasm";
import { groupedWorker } from "../../examples/groups/http.js";
import { sizes } from "./limits.js";

export default groupedWorker(module, sizes.map(n => "g" + n));
