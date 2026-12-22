// Only use known variants when constructing the staging hostname pattern.
export function variants(endpoints) {
  const names = Object.hasOwn(endpoints, "hybrid") ? ["hono", "akashi", "hybrid"]
    : Object.hasOwn(endpoints, "before") ? ["before", "wasm"] : ["hono", "wasm"];
  if (Object.keys(endpoints).length !== names.length || names.some(n => !Object.hasOwn(endpoints, n))) {
    throw new Error("Expected a complete staging deployment");
  }
  return names;
}

export function selectedVariants(args) {
  if (args.includes("--hybrid")) return ["hono", "akashi", "hybrid"];
  return args.includes("--buffers") ? ["before", "wasm"] : ["hono", "wasm"];
}
