# Field selection and filtered event totals

This Worker uses the [SIMD JSON scanner](../json/scan.rt) to select a field or aggregate readings without building a JavaScript object for each document. Its three exports share an import-free Wasm module compiled directly from Rattle MIR. The Worker uses a single 64 KiB page and requires Wasm SIMD.

## Run locally

Use the [SDK setup](../../README.md#quick-start) with [Akashi](https://github.com/relationalproof/akashi/tree/5b0e0112a2b2deefc75f1ce04a6750d537b19376) at `../hono` or set `AKASHI` to the checkout root. Run these commands from the repository root.

```sh
npm run build:events
npm run bundle:events
npm run dev:events
```

The bundle command performs a dry run into `dist/events/`. Try these requests from a second terminal.

```sh
curl -i 'http://localhost:8787/field?key=payload' \
  --data-binary '{"id":42,"payload": { "samples": [3, 4] }}'

printf '%s\n' '{"ok":true,"value":12}' '{"ok":false,"value":50}' '{"value":8,"ok":true}' |
  curl -i -H 'Content-Type: application/x-ndjson' --data-binary @- http://localhost:8787/events
```

The first response contains `{ "samples": [3, 4] }`. The second returns `{"records":3,"matched":2,"sum":20}`.

## API contract

Both endpoints accept fragmented POST bodies. The 32,456-byte limit applies to a whole document on `/field` and to each individual line on `/events`. An unknown path returns 404 and another method on a known path returns 405. Both use [Akashi's JSON rules](../json/README.md), including strict UTF-8, paired surrogate escapes, and a limit of 64 open containers.

### POST /field?key=…

A document larger than 32,456 bytes returns 413. The URL-decoded key names one field of the root object. A dot is a literal character. The first query parameter named `key` wins. An empty key is valid. A missing key parameter or a key longer than 256 UTF-8 bytes returns 400.

- A match returns 200 and the original JSON bytes of the value with media type `application/json`. The result includes quotes around a string and preserves whitespace inside arrays and objects, escape spellings, and numeric precision.
- A valid document without the field returns 404, including an array or scalar root. A present field whose value is `null` returns 200.
- Invalid JSON returns 400, even if a matching field appeared before the error.

Keys compare by decoded UTF-8 bytes with no Unicode normalization. As in Akashi's selector, the first matching field wins. For example, `{"\u0069d":1,"id":2}` selects `1` for `key=id`. JavaScript's `JSON.parse` keeps the last duplicate.

### POST /events

The request contains JSON Lines. LF ends a record, CRLF is accepted, and the last record can omit the newline. Blank lines count as invalid records. A trailing LF adds no record. The Worker accepts uploads spanning many Wasm pages without growing the instance. It counts bytes before LF, including any CR. It also checks the final unterminated line. If a line exceeds 32,456 bytes, the Worker cancels the reader and returns 413 with an empty body, discarding all prior totals. Otherwise a completed upload returns 200. [Platform upload and CPU limits](https://developers.cloudflare.com/workers/platform/limits/) still apply.

| Field | Meaning |
| --- | --- |
| `records` | All records, including malformed lines. An empty request has zero records. |
| `matched` | Valid root objects whose first `ok` is the boolean `true` and whose first `value` is an unsigned decimal integer token from 0 through 4,294,967,295. |
| `sum` | Exact sum over matched records, emitted as a decimal JSON number. Use a lossless JSON parser for totals above 9,007,199,254,740,991. |

An invalid UTF-8 sequence, malformed JSON, or schema mismatch excludes that row from both `matched` and `sum`. A string such as `"42"`, a negative number including `-0`, a decimal point, or an exponent disqualifies the reading. Nested fields never qualify. The [event declaration](events.rt) uses the [event_schema! macro](schema.rt) to generate a matcher and streaming exports. See the [reports Worker](../reports/README.md) for additional rules. The [grouped stats Worker](../groups/README.md) supports multiple ranges in one scan with its own build command and window size.

## Implementation and verification

For `/events`, the matcher checks flat ASCII objects without building a parser stack. It recognizes the first `ok` and `value` in either order, checks unsigned digits while accumulating the reading, and accepts short unescaped string and unsigned integer siblings. An ineligible first field can rule out a match immediately. Both malformed and ineligible records contribute exactly one to `records`. The matcher validates every contributing record through the final byte.

For an unrelated array or object, the matcher validates the container and resumes the root fields at the following delimiter. A compact container of plain ASCII strings or unsigned integers can finish within a 32-byte window. When a full SIMD load is available, the matcher checks for a possible closing delimiter before attempting this shortcut. A quote or a nested delimiter still needs validation. Larger containers and more complex values use the indexed scanner with one stack slot reserved for the root. Short documents under 32 bytes use the padded scanner for nested members.

Escaped keys, long strings, non-ASCII text, and whitespace before a colon can transfer the rest of the document to the general scanner. It resumes at the current key with the previously accepted predicates and measurement. This preserves the first decoded occurrence of each key and prevents an incomplete number from contributing a value. The root still requires a closing brace and allows only whitespace afterward.

Build the control with `bash tools/json.sh --events-generic` to bypass specialization. The [nested report comparison](../../bench/events/nested.md) measures both paths and the previous full restart.

For `/field`, the general scanner reports the key and raw value boundaries when it reaches the comma or closing brace of the root object. It still validates the remaining document. The [Rattle consumers](events.rt) discard partial results on failure. The general scanner pads short rows to 32 bytes with JSON whitespace.

The [binding](binding.js) reserves the top half of linear memory for three little-endian 64-bit results, two 16-byte slice descriptors, a 256-byte key, and the input. `akashi::events::field` returns HTTP status and a half-open byte range relative to the document. The JS binding copies that range before the next invocation can reuse the buffer. `akashi::events::aggregate` returns two counts and a 64-bit sum. The [Fetch adapter](fetch.js) calls these exports synchronously.

The [stream reader](stream.js) uses a request-local window of up to 32,457 bytes. For a positive Content-Length below 32,456, the first allocation is the declared length plus one byte. If this fills, the reader moves the bytes into a full window and keeps reading. A missing or excessive length starts with a full window. The actual bytes determine whether a line fits. See the [boundary measurements](../../bench/events/boundary.md). On Workers, [BYOB readAtLeast](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreambyobreader/) fills the space after any unfinished line. A short read signals EOF. A standard byte reader can return short chunks before EOF, so that path waits for `done`. For a non-byte stream the adapter copies each incoming chunk into the window in bounded slices. The upstream producer controls its own chunk size.

- On a full window, `akashi::events::prefix` returns the same three totals plus the byte count through the last LF. It skips the incomplete suffix. The extra byte allows a maximum-size line to end in LF. Zero bytes consumed means the line is too long.
- The binding temporarily uses key scratch for the four result words, the input descriptor, and one extra input byte. It reads the results before returning control to the caller. No request holds a Wasm view across a read.
- The reader moves the suffix to the front of its own window. UTF-8 sequences can span reads because splitting happens on raw LF bytes. At EOF, `aggregate` processes any remaining bytes once. The JS adapter adds the per-window sums using `BigInt`.

Run `npm run test:events` with the Rattle build tree. The [tests](../../test/events.test.js) compare raw and optimized Wasm with the original allocation-based native Akashi selector. They also check exact byte ranges, malformed input, duplicate names, wide sums, and concurrent workerd requests. They exercise every split of a mixed UTF-8 sample, exact-window EOF, cancellation, and an upload of 2,097,153 readings. The [differential tests](../../test/schema.test.js) check byte mutations, truncations, and stream windows against the general scanner. See the [six-rule measurements](../../bench/events/reductions.md) and [original hand-written matcher study](../../bench/events/schema.md).
