import { createWorker } from "../../examples/router/fetch.js";
import { createRouter } from "../../examples/router/router.js";
import router from "../../build/router.wasm";
import { routes } from "./large.js";

export default createWorker(createRouter(router, routes(), { indexed: true }));
