// Only allow named pairs. Never use an arbitrary endpoint key as a hostname pattern.
export function variants(endpoints) {
  return Object.hasOwn(endpoints, "before") ? ["before", "wasm"] : ["hono", "wasm"];
}
