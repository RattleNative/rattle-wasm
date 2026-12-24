import { groupInputs } from "./fixtures.js";

export const prefixSizes = [8, 16];
export const implementations = ["direct", "auto", "hono"];
export const prefixCases = prefixSizes.flatMap(n => implementations.map(method => ({
  n, name: method + n, label: method + "-" + n,
})));

export function prefixInputs(kib = 256) {
  const fixtures = groupInputs(kib);
  return prefixCases.map(({ n, name, label }, i) => {
    const { body, expected } = fixtures.find(f => f.path === "/g" + n);
    return { path: "/" + name + "?case=" + label, label, body,
      expected: expected.padEnd(1024 + i), status: 200 };
  });
}
