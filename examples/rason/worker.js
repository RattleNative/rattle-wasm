import module from "../../build/rason.wasm";
import { latencyWorker } from "./http.js";

export default latencyWorker(module, "rason");
