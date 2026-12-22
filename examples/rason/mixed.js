import module from "../../build/rason-mixed.wasm";
import { latencyWorker } from "./http.js";

export default latencyWorker(module, "rason");
