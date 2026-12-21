import { createWorker } from "./fetch.js";
import router from "../../build/router.wasm";
import { createRouter } from "./router.js";

const match = createRouter(router, [
  ["/health", "exact", 0],
  ["/users", "param", 7],
  ["/assets", "wildcard", 8],
  ["/org", "segments", 9, ":user/items/:item"],
]);

export default createWorker(match);
