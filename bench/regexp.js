import { createWorker } from "../examples/router/fetch.js";
import { match } from "./lookup/hono.js";

export default createWorker(match);
