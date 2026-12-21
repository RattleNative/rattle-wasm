import { getWorker } from "../../examples/router/fetch.js";
import { bindResponse } from "../../examples/response/response.js";
import module from "../../build/response.wasm";
import { routes } from "./large.js";

export default getWorker(bindResponse(new WebAssembly.Instance(module).exports, routes(), { indexed: true }));
