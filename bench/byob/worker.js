import module from "../../build/fused-hybrid.wasm";

// Use a fresh instance per probe. Even if a future runtime accepts this
// destination, two pending reads must never share the same scratch region.
export default {
  async fetch(request) {
    const [, method, kind] = new URL(request.url).pathname.split("/");
    if (!request.body || !["read", "readAtLeast"].includes(method) || !["plain", "wasm"].includes(kind)) {
      return new Response(null, { status: 400 });
    }
    const { memory, __input_base } = new WebAssembly.Instance(module).exports;
    const offset = __input_base.value + 40;
    const buffer = kind === "wasm" ? memory.buffer : new ArrayBuffer(memory.buffer.byteLength);
    const target = new Uint8Array(buffer, offset);
    const reader = request.body.getReader({ mode: "byob" });
    let result;
    try {
      const { value } = await (method === "read" ? reader.read(target) : reader.readAtLeast(1, target));
      result = { length: value.byteLength, byte: value[0], aliasesWasm: value.buffer === memory.buffer };
    } catch (error) {
      result = { error: error.name, message: error.message };
    } finally {
      reader.releaseLock();
    }
    return Response.json({ ...result, targetBytes: target.byteLength, wasmByte: new Uint8Array(memory.buffer)[offset] });
  },
};
