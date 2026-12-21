export function routes() {
  return Array.from({ length: 256 }, (_, id) =>
    ["/r" + String(id).padStart(4, "0"), "param", id]);
}

export function largeRouter(entries, Router) {
  const router = new Router();
  for (const [prefix, , id] of entries) router.add("GET", prefix + "/:id", id);
  return path => {
    const [hits] = router.match("GET", path);
    return hits.length ? { id: hits[0][0], capture: path.slice(7) } : null;
  };
}
