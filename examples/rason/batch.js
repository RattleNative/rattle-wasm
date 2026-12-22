import module from "../../build/rason-both.wasm";
import { latencyWorker } from "./http.js";

export default latencyWorker(module, "rason");
