import { createWorker } from "./fetch.js";
import router from "../../build/router.wasm";
import { createRouter } from "./router.js";
import { routes } from "./routes.js";

export default createWorker(createRouter(router, routes));
