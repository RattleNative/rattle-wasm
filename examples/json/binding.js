import { createByteBinding } from "../bytes.js";

export function bindJson(module) {
  const bind = createByteBinding(module);
  const document = bind("akashi::scan::valid_json");
  const batch = bind("akashi::batch::summarize");
  return {
    capacity: document.capacity,
    valid(bytes) {
      return document.run(bytes).result.getUint8(0) !== 0;
    },
    summarize(bytes) {
      const { result } = batch.run(bytes);
      // Each count fits in the low word because it cannot exceed the input size.
      return {
        records: result.getUint32(0, true),
        valid: result.getUint32(8, true),
        firstInvalid: result.getUint32(16, true),
      };
    },
  };
}
