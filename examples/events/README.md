# Field selection and filtered event totals

This Worker uses the [SIMD JSON scanner](../json/scan.rt) to select a field or aggregate readings without building a JavaScript object for each document. Its two exports share an import-free Wasm module compiled directly from Rattle MIR. The Worker uses a single 64 KiB page and requires Wasm SIMD.

## Run locally

Use the [SDK setup](../../README.md#quick-start) with [Akashi](https://github.com/relationalproof/akashi/tree/74d79b03fa2d20912eece099c9df1e67c092145b) at `../hono` or set `AKASHI` to the checkout root. Run these commands from the repository root.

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

Both endpoints accept POST bodies up to 32,456 bytes, including fragmented uploads. Larger bodies return 413. An unknown path returns 404 and another method on a known path returns 405. Both use [Akashi's JSON rules](../json/README.md), including strict UTF-8, paired surrogate escapes, and a limit of 64 open containers.

### POST /field?key=…

The URL-decoded key names one field of the root object. A dot is a literal character. The first query parameter named `key` wins. An empty key is valid. A missing key parameter or a key longer than 256 UTF-8 bytes returns 400.

- A match returns 200 and the original JSON bytes of the value with media type `application/json`. The result includes quotes around a string and preserves whitespace inside arrays and objects, escape spellings, and numeric precision.
- A valid document without the field returns 404, including an array or scalar root. A present field whose value is `null` returns 200.
- Invalid JSON returns 400, even if a matching field appeared before the error.

Keys compare by decoded UTF-8 bytes with no Unicode normalization. As in Akashi's selector, the first matching field wins. For example, `{"\\u0069d":1,"id":2}` selects `1` for `key=id`. JavaScript's `JSON.parse` keeps the last duplicate.

### POST /events

The request contains JSON Lines. LF ends a record, CRLF is accepted, and the last record can omit the newline. Blank lines count as invalid records. A trailing LF adds no record. The response is always 200 for a body within the size limit.

| Field | Meaning |
| --- | --- |
| `records` | All records, including malformed lines. An empty request has zero records. |
| `matched` | Valid root objects whose first `ok` is the boolean `true` and whose first `value` is an unsigned decimal integer token from 0 through 4,294,967,295. |
| `sum` | Exact sum over matched records. The size limit keeps the total below the JS safe integer limit. |

An invalid UTF-8 sequence, malformed JSON, or schema mismatch excludes that row from both `matched` and `sum`. A string such as `"42"`, a negative number including `-0`, a decimal point, or an exponent disqualifies the reading. Nested fields never qualify. The filter and aggregation are defined in [events.rt](events.rt).

## Implementation and verification

The scanner reports the key and raw value boundaries when it reaches the comma or closing brace of the root object. It still validates the remaining document. The [Rattle consumers](events.rt) discard partial results on failure. Short rows use a 32-byte local buffer padded with JSON whitespace. The entire batch crosses into Wasm once.

The [binding](binding.js) reserves the top half of linear memory for three little-endian 64-bit results, two 16-byte slice descriptors, a 256-byte key, and the input. `akashi::events::field` returns HTTP status and a half-open byte range relative to the document. The JS binding copies that range before the next invocation can reuse the buffer. `akashi::events::aggregate` returns three counts, with a 64-bit sum. The [Fetch adapter](fetch.js) completes all asynchronous reads before it accesses this memory.

Run `npm run test:events` with the Rattle build tree. The [tests](../../test/events.test.js) compare raw and optimized Wasm with the original allocation-based native Akashi selector. They also check exact byte ranges, malformed input, duplicate names, wide sums, and concurrent workerd requests. See the [performance study](../../bench/events/README.md) for the Hono and plain JS comparisons.
