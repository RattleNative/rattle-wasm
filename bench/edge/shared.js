import { paddedWorker } from "../groups/sizes.js";
import { jsWorker } from "./control.js";
import { edgeWorker } from "../../examples/edge/wasm.js";
import { fusedWorker } from "../../examples/edge/fast/binding.js";

// Use one origin and one compiled module. Each Wasm arm owns its scratch page.
export function sharedEdgeWorker(module) {
  return paddedWorker([jsWorker(), edgeWorker(module, { vector: false }), edgeWorker(module), fusedWorker(module)]);
}
