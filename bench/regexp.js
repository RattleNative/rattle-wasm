import { createWorker } from "../examples/router/fetch.js";
import { smallRouter } from "./lookup/hono.js";

export default createWorker(smallRouter());
