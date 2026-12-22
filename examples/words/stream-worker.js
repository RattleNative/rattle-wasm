import module from "../../build/words.wasm";
import { wordStreamWorker } from "./stream.js";

export default wordStreamWorker(module);
