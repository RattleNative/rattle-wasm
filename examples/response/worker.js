import { getWorker } from "../router/fetch.js";
import { routes } from "../router/routes.js";
import { bindResponse } from "./response.js";
import module from "../../build/response.wasm";

export default getWorker(bindResponse(new WebAssembly.Instance(module).exports, routes));
