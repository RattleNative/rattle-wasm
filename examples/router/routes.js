export const routes = [
  ["/health", "exact", 0],
  ["/users", "param", 7],
  ["/assets", "wildcard", 8],
  ["/org", "segments", 9, ":user/items/:item"],
];
