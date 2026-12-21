import json from "../../build/json.wasm";
import { bindJson } from "./binding.js";
import { createWorker } from "./fetch.js";

export default createWorker(bindJson(json));
