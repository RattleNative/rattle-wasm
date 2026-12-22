import module from "../../build/rgba.wasm";
import { rgbaWorker } from "./stream.js";

export default rgbaWorker(module);
