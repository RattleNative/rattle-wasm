# JSON validation on Workers

Use this Worker to check a UTF-8 document or count valid JSON Lines records. The two endpoints share one import-free Wasm module. The [build script](../../tools/json.sh) stages a copy of Akashi, adds [a scanner](scan.rt) and [a batch function](batch.rt), and compiles both exports from Rattle MIR. It leaves the Akashi checkout unchanged. The Worker needs a runtime with Wasm SIMD support.

## Run locally

Follow the [SDK setup](../../README.md#quick-start) and put [Akashi](https://github.com/relationalproof/akashi/tree/5b0e0112a2b2deefc75f1ce04a6750d537b19376) at `../hono` or set `AKASHI` to its root. Run these commands from the rattle-wasm root. Building this Worker requires no Rust compiler.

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

The [Fetch adapter](fetch.js) finishes reading the bounded body before it borrows shared Wasm memory. The [binding](binding.js) copies the bytes once into the module, calls one synchronous export, and reads the result before the next request can reuse the buffer. The batch function finds LF bytes in 64-byte SIMD blocks, handles a final 32-byte block when available, scans the remaining bytes individually, and calls the scanner for each record inside Wasm.

The HTTP endpoints and `bindJson` API are unchanged. Direct Wasm callers should use `akashi::scan::valid_json` in place of `akashi::body::valid_json`. The batch export remains `akashi::batch::summarize`. Both functions keep the same address-based ABI. The original validator remains available internally. Exporting both paths in a single module slowed down the fallback in local tests, so the benchmark builds a separate control.

The compact module starts with one 64 KiB page. Its upper half holds 24 bytes of output, a 16-byte slice descriptor, and the input. The three result fields are little-endian 64-bit counts. The input limit keeps every count within the low 32 bits. The page size excludes JavaScript buffers, compiled code, and runtime memory.

### How the scanner decides

The [scanner](scan.rt) keeps two 32-bit masks for the block it is processing. It never allocates a list of offsets for the whole document. Inputs shorter than 32 bytes use the original Akashi validator, except for short unescaped ASCII strings that the scanner can validate directly.

- **Outside a string**, the mask marks braces, brackets, commas, colons, quotes, backslashes, spaces, and control bytes. Counting trailing zeros locates the next boundary. The scanner checks simple integers and booleans directly and delegates other atoms to Akashi. Its structural state machine checks punctuation and maintains a stack of up to 64 closing delimiters. A raw NUL is invalid even though Akashi internally uses token zero to represent a validated atom.
- **Inside a string**, only quotes, backslashes, and control bytes matter. This mask ignores punctuation in the string. For an escape, the scanner advances through Akashi's string states until it returns to ordinary text or rejects the input. This includes escaped quotes, Unicode escapes, and required surrogate pairs. A complete block of ordinary string bytes needs no further processing.
- **At an array opener**, Akashi checks the grammar and depth before the scanner starts a numeric run. The same SIMD masks validate the numbers and locate the first byte outside the numeric grammar. If it is a closing bracket, the scanner checks the remaining lanes up to that bracket. For mixed contents, it resumes structural parsing after the last verified comma. This leaves the pending number and any unvalidated bytes in the final block for the ordinary parser.
- **At the end of a block**, the next load can overlap the last one to keep all reads in bounds. Shifting the mask discards previously consumed lanes. If the scanner sees a non-ASCII byte, it checks the complete document with Rattle's UTF-8 validator. An escape or numeric leaf can jump over blocks only after confirming that the skipped bytes are ASCII.

The [build script](../../tools/json.sh) makes four private Akashi functions visible inside the temporary crate. It changes the visibility of `atom`, `step`, `space`, and `string_step` and preserves their implementations. A change to those interfaces may require updating this integration.

### Numeric arrays

The number path classifies 32 bytes at a time. Bit zero stands for the first byte. A comma must follow a digit, allowing intervening JSON whitespace. A minus sign may start a number or follow an exponent marker. A plus sign may follow only an exponent marker. The scanner rejects leading zeros in integer parts and requires a digit at the end of each number.

To detect repeated decimal points or points after an exponent, the scanner adds marker bits to a mask of non-comma positions. Each marker starts a carry that stops at the next comma. XOR with the two operands leaves the incoming carry at each position. A second mask tracks exponents alone. Both carries survive block boundaries.

The same operation carries a preceding digit or comma across spaces, tabs, CR, and LF. Whitespace after a digit ends that number. For example, `[1 , -2]` is valid, while `[1 2]`, `[- 2]`, and `[1e +2]` are invalid. An empty array may contain only whitespace.

These checks validate syntax without converting digits to numbers or building a syntax tree. The scanner has no formal equivalence proof.

The [event Worker](../events/README.md) uses the same scanner with a receiver for root field ranges. The validator disables those callbacks.

### Verification

Run `npm run test:json` with the Rattle build tree to compare against native x86-64 Rattle. The [tests](../../test/json.test.js) also compile both the scanner and the original validator without optimization using the two-page ABI. They exercise block boundaries, every possible replacement byte at selected offsets, nested and escaped documents, fragmented requests, and workerd concurrency. A seeded test compares 10,000 generated documents and 100,000 individual byte mutations with the original Akashi validator. See the [benchmark](../../bench/json/README.md) for comparisons with Hono and plain JavaScript.
