# JSON validation on Workers

Use this Worker to check a UTF-8 document or count valid JSON Lines records. The two endpoints share one import-free Wasm module. The [build script](../../tools/json.sh) stages a copy of Akashi, adds [a scanner](scan.rt) and [a batch function](batch.rt), and compiles both exports from Rattle MIR. It leaves the Akashi checkout unchanged. The Worker needs a runtime with Wasm SIMD support.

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

The [Fetch adapter](fetch.js) finishes reading the bounded body before it borrows shared Wasm memory. The [binding](binding.js) copies the bytes once into the module, calls one synchronous export, and reads the result before the next request can reuse the buffer. The batch function finds LF bytes in 32-byte blocks with SIMD, processes leftover bytes individually, and calls the scanner for each record inside Wasm.

The HTTP endpoints and `bindJson` API are unchanged. Direct Wasm callers should use `akashi::scan::valid_json` in place of `akashi::body::valid_json`. The batch export remains `akashi::batch::summarize`. Both functions keep the same address-based ABI. The original validator remains available internally. Exporting both paths in a single module slowed down the fallback in local tests, so the benchmark builds a separate control.

The compact module starts with one 64 KiB page. Its upper half holds 24 bytes of output, a 16-byte slice descriptor, and the input. The three result fields are little-endian 64-bit counts. The input limit keeps every count within the low 32 bits. The page size excludes JavaScript buffers, compiled code, and runtime memory.

### How the scanner decides

The scanner specializes two kinds of complete JSON documents. It checks the opening and closing byte and requires at least 32 interior bytes for a vector load. A short input, whitespace around the document, or an unsupported token takes the regular Akashi path.

- **Flat number arrays.** The scanner classifies 32 bytes at a time. Bit zero stands for the first byte. A comma must follow a digit. A minus sign can follow an array opener, a comma, or an exponent marker. A plus sign can follow only an exponent marker. The scanner rejects leading zeros in integer parts and requires a digit at the end. The allowed alphabet is ASCII, so these arrays already satisfy UTF-8 validation.
- **Decimal points and exponents.** The scanner requires a preceding digit for each point and exponent marker. To detect a second point or a point after an exponent, it adds the point and exponent bits to a bitmask of non-comma positions. Each marker starts a carry that stops at the next comma. XOR with the two operands leaves the incoming carry at each position. A second mask tracks exponents alone. The scanner keeps both carries between blocks. It overlaps the final load with the preceding block and shifts out already processed lanes.
- **Plain strings.** A quote, backslash, control byte, or non-ASCII byte sends the whole document to Akashi for escape, grammar, and UTF-8 handling. For an otherwise ordinary string the scanner only needs to check the interior. Rechecking an overlapping tail cannot change the answer.

These checks are specific to validation. They do not convert digits to numbers or produce a syntax tree. If an unsupported byte appears near the end of a document, the fallback can scan much of the same input again. The scanner is tested against native Akashi and carries no formal equivalence proof.

### Verification

Run `npm run test:json` with the Rattle build tree to compare against native x86-64 Rattle. The [tests](../../test/json.test.js) also compile both the scanner and the original validator without optimization using the two-page ABI. They exercise numeric transitions across block boundaries, every possible replacement byte at selected offsets, fragmented requests, and workerd concurrency. See the [benchmark](../../bench/json/README.md) for comparisons with Hono and plain JavaScript.
