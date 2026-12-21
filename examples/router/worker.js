import router from "../../build/router.wasm";
import { createRouter } from "./router.js";

const match = createRouter(router, [
  ["/health", "exact", 0],
  ["/users", "param", 7],
  ["/assets", "wildcard", 8],
  ["/org", "segments", 9, ":user/items/:item"],
]);

export default {
  fetch(request) {
    if (request.method !== "GET") {
      return new Response(null, { status: 405, headers: { Allow: "GET" } });
    }
    const path = new URL(request.url).pathname;
    if (path.length > 8192) return new Response(null, { status: 414 });
    const hit = match(path);
    return hit ? Response.json(hit) : new Response(null, { status: 404 });
  },
};
