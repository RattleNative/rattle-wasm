import assert from "node:assert/strict";

// A single byte makes a successful read unambiguous even on a slow stream.
export async function checkTargets(origin, key) {
  const headers = key ? { "X-Stage-Key": key } : {};
  const results = [];
  for (const method of ["read", "readAtLeast"]) {
    for (const kind of ["plain", "wasm"]) {
      const samples = await Promise.all(Array.from({ length: 8 }, async (_, lane) => {
        const byte = lane + 1;
        const response = await fetch(new URL("/" + method + "/" + kind, origin), {
          method: "POST", body: Uint8Array.of(byte), headers, redirect: "error", signal: AbortSignal.timeout(15000),
        });
        assert.equal(response.status, 200);
        const sample = await response.json();
        if (kind === "plain") {
          assert.deepEqual(sample, { length: 1, byte, aliasesWasm: false, targetBytes: 0, wasmByte: 0 });
        } else {
          assert.equal(sample.error, "TypeError");
          assert.match(sample.message, /non-detachable ArrayBuffer/);
          assert.equal(sample.targetBytes, 32728);
          assert.equal(sample.wasmByte, 0);
        }
        return sample;
      }));
      results.push({ method, kind, checked: samples.length, first: samples[0] });
    }
  }
  return results;
}
