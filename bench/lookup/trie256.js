import { TrieRouter } from "hono/router/trie-router";
import { createWorker } from "../../examples/router/fetch.js";
import { largeRouter, routes } from "./large.js";

export default createWorker(largeRouter(routes(), TrieRouter));
