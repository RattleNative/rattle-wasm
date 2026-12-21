import { RegExpRouter } from "hono/router/reg-exp-router";

// Match the four successful GET cases and return the same raw suffix as Akashi.
export function smallRouter(Router = RegExpRouter) {
  const router = new Router();
  router.add("GET", "/health", 0);
  router.add("GET", "/users/:id", 7);
  router.add("GET", "/assets/*", 8);
  router.add("GET", "/org/:user/items/:item", 9);
  const start = { 0: 7, 7: 7, 8: 8, 9: 5 };
  return path => {
    const [matches] = router.match("GET", path);
    if (!matches.length) return null;
    const id = matches[0][0];
    return { id, capture: path.slice(start[id]) };
  };
}
