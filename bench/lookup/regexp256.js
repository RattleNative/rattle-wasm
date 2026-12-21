import { RegExpRouter } from "hono/router/reg-exp-router";
import { createWorker } from "../../examples/router/fetch.js";
import { largeRouter, routes } from "./large.js";

export default createWorker(largeRouter(routes(), RegExpRouter));
