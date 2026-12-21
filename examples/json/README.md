# JSON validation on Workers

Use this Worker to check a UTF-8 document or count valid JSON Lines records. The two endpoints share one import-free Wasm module. The [build script](../../tools/json.sh) stages a copy of Akashi, adds [a batch function](batch.rt), and compiles both exports from Rattle MIR. Akashi's validator, grammar, and UTF-8 checks stay intact. The Worker needs a runtime with Wasm SIMD support.

## Run locally

Follow the [SDK setup](../../README.md#quick-start) and put [Akashi](https://github.com/relationalproof/akashi/tree/74d79b03fa2d20912eece099c9df1e67c092145b) at `../hono` or set `AKASHI` to its root. Run these commands from the rattle-wasm root. Building this Worker requires no Rust compiler.

```sh
npm run build:json
npm run bundle:json
npm run dev:json
```

The bundle command performs a dry run and writes to `dist/json/`. In a second terminal, send a document and a batch.

```sh
curl -i --data-binary '{"id":42}' http://localhost:8787/valid-json
printf '%s\n' '{"id":42}' '[01]' 'true' |
  curl -i -H 'Content-Type: application/x-ndjson' --data-binary @- http://localhost:8787/batch
```

| POST endpoint | Result |
| --- | --- |
| `/valid-json` | HTTP 200 with `valid` or HTTP 400 with `invalid`. |
| `/batch` | HTTP 200 with a summary. The example returns `{"records":3,"valid":2,"firstInvalid":2}`. |

The batch endpoint splits on LF. It accepts CRLF because CR is JSON whitespace. A blank line counts as an invalid record. The final record may omit LF. A trailing LF adds no record. An empty body gives zero records. The first invalid line uses one-based numbering, with zero for an entirely valid batch. A malformed UTF-8 sequence affects only its own line.

Both endpoints reject bodies over 32,728 bytes with 413, including fragmented bodies. A known path with another method returns 405. An unknown path returns 404. The validator rejects a leading UTF-8 BOM, unpaired surrogate escapes, and nesting beyond 64 containers. JavaScript's `JSON.parse` accepts unpaired surrogate escapes and deeper nesting. The Worker checks syntax and encoding only. It does not validate a schema or return parsed values.

## Execution and tests

The [Fetch adapter](fetch.js) finishes reading the bounded body before it borrows shared Wasm memory. The [binding](binding.js) copies the bytes once into the module, calls one synchronous export, and reads the result before the next request can reuse the buffer. The batch function finds LF bytes in 32-byte blocks with SIMD, processes leftover bytes individually, and calls Akashi for each record inside Wasm.

The compact module starts with one 64 KiB page. Its upper half holds 24 bytes of output, a 16-byte slice descriptor, and the input. The three result fields are little-endian 64-bit counts. The input limit keeps every count within the low 32 bits. The page size excludes JavaScript buffers, compiled code, and runtime memory.

Run `npm run test:json` with the Rattle build tree to compare against native x86-64 Rattle. The [tests](../../test/json.test.js) also compile the original validator without the optimizer using the two-page ABI, exercise line boundaries, and send fragmented and concurrent requests through workerd. See the [benchmark](../../bench/json/README.md) for comparisons with Hono and plain JavaScript.
