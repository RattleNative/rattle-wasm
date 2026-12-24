import assert from "node:assert/strict";
import { groupWindow } from "../examples/groups/http.js";

export function comparator(binary, reference, ordered, groups) {
  const api = new WebAssembly.Instance(binary).exports;
  const base = api.__input_base.value;
  const view = new Uint32Array(api.memory.buffer, base);
  const input = new Uint8Array(api.memory.buffer, base + 576, groupWindow);
  view[136] = input.byteOffset;
  return bytes => {
    input.set(bytes);
    view[138] = bytes.length;
    const run = name => {
      api["akashi::" + name + "::aggregate"](base, base + 544);
      return view.slice(0, 2 + groups * 8);
    };
    const expected = run(reference);
    const actual = run(ordered);
    if (!Buffer.from(actual.buffer).equals(Buffer.from(expected.buffer))) {
      assert.deepEqual(actual, expected, bytes.toString("hex"));
    }
    return actual;
  };
}
