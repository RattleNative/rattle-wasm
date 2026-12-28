# Declarative grouped statistics

Use `stats` with `by` when several ranges of the same measurement share a filter. The [example](latency.rt) reports uncached successful requests by latency in milliseconds.

```rust
crate::event_schema!(b"cached" == false && b"status" in 200..=299, stats b"duration_ms" by [
    0..=9, 10..=99, 100..=999, 1000..=4294967295,
]);
```

Rattle expands the [schema macro](../events/schema.rt) into one row matcher and chooses the range update strategy at compile time. Each row is parsed once. Each matching range receives a count, sum, minimum, and maximum.

- Declare 1–16 inclusive unsigned 32-bit ranges in response order. Reversed bounds and more than 16 groups fail compilation.
- Ranges can overlap. For example, with `[0..=9, 0..=99]` a 7 ms measurement updates both groups. A value in a gap contributes to neither. Adding the counts only gives a total for a complete, disjoint partition.
- All ranges share the predicates and one numeric field. To change the predicates or field, declare another schema. The original scalar and ungrouped statistics syntax is unchanged.

## Automatic cumulative thresholds

With 8–16 ranges starting at zero and equally spaced upper bounds in ascending order, the compiler can update one bin per match. The first range determines the width. For width 10, the inclusive upper bounds must be 9, 19, 29, and so on.

```rust
crate::event_schema!(b"cached" == false && b"status" in 200..=299, stats b"duration_ms" by [
    0..=9, 0..=19, 0..=29, 0..=39, 0..=49, 0..=59, 0..=69, 0..=79,
]);
```

A 12 ms request increments the 10–19 ms bin once. At the end of the input window, an in-place prefix scan includes that request in every group ending at 19 ms or higher. A value over 79 contributes to no group. The result layout and the streaming merge stay the same.

Both the default and `ordered` matchers use this optimization automatically. Smaller reports, nonzero lower bounds, uneven spacing, duplicate thresholds, and other orders keep independent range checks. The original four-range example above follows this path. See the [distribution and Worker measurements](../../bench/groups/prefix.md) for workloads that benefit most.

## Run the example

Follow the [event example setup](../events/README.md#run-locally). From the repository root, run the following commands.

```sh
npm run test:groups
npm run bundle:groups
npx wrangler dev --local --config examples/groups/wrangler.jsonc
```

The bundle command performs a dry run. In a second terminal, send JSON Lines to the running Worker.

```sh
printf '%s\n' '{"cached":false,"status":200,"duration_ms":9}' '{"cached":false,"status":204,"duration_ms":10}' |
  curl -sS --data-binary @- http://localhost:8787/latency
```

The response preserves declaration order. Empty groups use null extrema.

```json
{
  "records": 2,
  "groups": [
    {"lo":0,"hi":9,"count":1,"sum":9,"min":9,"max":9},
    {"lo":10,"hi":99,"count":1,"sum":10,"min":10,"max":10},
    {"lo":100,"hi":999,"count":0,"sum":0,"min":null,"max":null},
    {"lo":1000,"hi":4294967295,"count":0,"sum":0,"min":null,"max":null}
  ]
}
```

Blank, malformed, and rejected rows count toward `records`. The matcher follows the [event rules](../events/README.md#api-contract). A final LF is optional. The grouped adapter accepts up to **32,191 bytes before LF** including a possible CR. A longer row discards all totals and returns 413. Sums are emitted as exact decimal JSON numbers. Use a decoder that preserves large integers when needed.

## Build a custom Worker

```sh
bash tools/json.sh --groups-hybrid build/grouped-latency.wasm examples/groups/latency.rt
```

Supply one or more schema files and pass their basenames without `.rt` to [groupedWorker](worker.js). Each name registers one POST route. A module shares one 64 KiB page across routes. The binding reads `ranges` once per schema at startup. Each request holds its own totals and reads up to four 32,192-byte windows at a time into request-local storage. Only synchronous processing touches the shared input.

Relative to the host base, the first 520 bytes hold a record count and up to 16 groups of four little-endian u64 values. The benchmark control uses offsets 528 and 532 for range arguments. The slice descriptor begins at 544, and the input begins at 576. The input and results stay disjoint even at 16 groups. See the [CPU and memory measurements](../../bench/groups/README.md).

## Try Wasm JSON output

The [optional Worker](output.js) accepts the same uploads and returns the same JSON. Use the request above with this local server.

```sh
npm run bundle:groups:output
npx wrangler dev --local --config examples/groups/wrangler.output.jsonc
```

For custom schemas, use `--groups-output-hybrid` with `tools/json.sh` and pass the module and route names to [compactWorker](compact.js). This binding uses little-endian typed arrays. The default example keeps its original object accumulators. The [four-way comparison](../../bench/groups/output.md) shows how the memory results change with concurrency.

Each request owns a `Uint32Array` with two words for the record count. Each group adds nine words for the two inclusive bounds, a 64-bit count, a 96-bit sum, and two extrema. At 16 groups the array holds 584 bytes. The adapter clears it on success, rejection, or read failure, and retains at most one spare per route. Overlapping requests use independent arrays. A sum of unsigned 32-bit measurements fits in 96 bits for any 64-bit count.

At EOF, the adapter reuses the input region. It places the totals at offset 576 and reserves 2,560 bytes starting at offset 1,280 for the [Rattle encoder](output.rt). The adapter copies the encoded bytes before returning the response so later calls can reuse the same 64 KiB page. The benchmark's `packed` control uses the same adapter with a regular single-pass module. Its JavaScript renderer converts only wide integers to BigInt at EOF.

## Reuse an upload buffer

To try the [concurrency experiment](../../bench/groups/reuse.md), pass `{ reuseReads: true }` as the third argument to `compactWorker`. The default is off. This setting applies to the full four-window BYOB path. Small requests with a shorter length hint and ordinary streams bypass it.

One Worker instance keeps at most one 128,768-byte spare across all group routes. Each request removes the spare before starting a read. Overlapping reads allocate their own storage if the slot is empty. BYOB transfers the target, so only the final returned buffer can go back into the slot. The adapter finishes consuming the last line and clears the entire buffer before saving it. A rejected upload or failed read leaves its buffer out of the slot.

This bounds idle storage while allowing concurrent uploads to proceed independently. The slot can save allocations when requests finish between arrivals. It cannot reduce the storage needed for simultaneously active reads.

## Try ordered field matching

Use the optional `ordered` hint for compact JSON Lines from a producer that usually emits the predicate keys in declaration order, then the measurement. It is available for grouped statistics. For example, the following declaration favors rows such as `{"cached":false,"status":200,"duration_ms":37}`.

```rust
crate::event_schema!(b"cached" == false && b"status" in 200..=299, stats b"duration_ms" by [
    0..=9, 10..=99, 100..=999, 1000..=4294967295,
], ordered);
```

Add the hint to the schema and use the [same build command](#build-a-custom-worker). The `aggregate` and `ranges` exports, JSON output, and input limits are unchanged. The default matcher remains available by omitting the hint. Field order is a performance hint only. Reordered or escaped keys, whitespace, extra members, and duplicate fields still use the original matching rules.

The macro packs a quoted key and colon into up to two 64-bit comparisons. For a Boolean predicate the pattern includes the expected literal and following comma. A longer pattern, missing key, or different spelling transfers control to the existing matcher at the last complete member. Ambiguous numeric tokens can restart the row. No range receives a value before the row qualifies.

Check the [paired measurements](../../bench/groups/ordered.md) before enabling this option. A producer that frequently sends the measurement first can incur extra work. The hint does not apply to the separate single-range benchmark control.

## Generate SIMD field checks

For compact JSON Lines with three fields in varying orders, add `, simd` to a cumulative report. The input stays JSONL. The following complete module can be saved as `build/service.rt`.

```rust
#![dialect(Rattle)]

crate::event_schema!(b"ready" == true && b"grade" in 17..=315, stats b"size" by [
    0..=24, 0..=49, 0..=74, 0..=99,
], simd);
```

```sh
bash tools/json.sh --groups-output-hybrid build/service.wasm build/service.rt
```

Bind the `service` module with [compactWorker](compact.js). A row such as `{"size":25,"grade":100,"ready":true}` contributes to the last three groups. The generated report exports the same `ranges` and `aggregate` functions as the other grouped reports.

- Declare a Boolean equality, an inclusive integer range inside 0–999, and one unsigned measurement, in that order. Use three distinct unescaped ASCII field names of 1–13 bytes.
- Use 1–16 cumulative ranges with a uniform step, starting at zero and ending at or below 999. Other shapes can use the existing default or `ordered` matcher.
- The [generated scanner](../events/simd.rt) recognizes all six field orders. It tries the declared order first for short keys and three-digit predicates. It sends short tails, extra fields, duplicate keys, escaped names, and unsupported formatting through the ordinary ordered reader from the beginning of that row.
- The histogram reserves four bytes per possible value and one extra counter for excluded rows. The example needs 404 bytes per call. Very small windows can spend more time clearing and merging counters than reading records.

This optimization only computes grouped statistics. For example, a ten-digit integer outside the unsigned 32-bit domain and a valid number above the final threshold both contribute no measurement. Use a JSON validator when validity itself matters.

## Serve three input formats

The [SDK Worker](sdk.js) accepts JSON Lines, gzipped JSON Lines, and compact records on each of two routes. Use this opt-in build when you control a producer and want to send fewer bytes. The regular grouped Worker stays unchanged.

```sh
npm run test:groups:sdk
npm run bundle:groups:sdk
npx wrangler dev --local --config examples/groups/wrangler.sdk.jsonc
```

The build creates `reports.wasm`, a standalone TypeScript producer, JavaScript, and type declarations under `build/group-sdk/`. The producer has no runtime dependencies. Run the following as an ES module from the repository root.

```ts
import { producers } from "./build/group-sdk/reports.js";

const { latency } = producers;
const body = latency.encode([{ cached: false, status: 200, duration_ms: 10 }]);
const response = await fetch(new URL(latency.path, "http://localhost:8787"), {
  method: "POST",
  headers: { "Content-Type": latency.contentType },
  body,
});
if (!response.ok) throw new Error(`Report failed with HTTP ${response.status}`);
console.log(await response.json());
```

These requests produce the same report. The first group is empty and the remaining 15 groups each contain the 10 ms measurement.

```sh
row='{"cached":false,"status":200,"duration_ms":10}'
printf '%s\n' "$row" | curl -fsS -H 'Content-Type: application/x-ndjson' --data-binary @- http://localhost:8787/latency
printf '%s\n' "$row" | gzip -c | curl -fsS -H 'Content-Type: application/gzip' --data-binary @- http://localhost:8787/latency
```

### Add a schema

Use the [SIMD constraints](#generate-simd-field-checks) above and append `, compact` after `simd`. For example, [quality.rt](schemas/quality.rt) defines the second route.

```rust
#![dialect(Rattle)]

crate::event_schema!(b"ready" == true && b"grade" in 17..=315, stats b"size" by [
    0..=24, 0..=49, 0..=74, 0..=99,
], simd, compact);
```

Add the file to `examples/groups/schemas/`, register its basename in [sdk.js](sdk.js), and run `npm run build:groups:sdk`. For a separate build, run the following and pass the resulting module and route names to [transportWorker](transport.js).

```sh
bash tools/json.sh --groups-compact-hybrid build/custom.wasm examples/groups/schemas/quality.rt
```

The [generator](../../tools/group-producer.js) reads field names from the compiled module to produce `build/custom.ts`. Here, `producers.quality.encode([{ ready: true, grade: 100, size: 25 }])` creates a record for `POST /quality`. The two decoders use the same Rattle predicates, thresholds, and histogram finalization. Gzip streams into the JSONL decoder. All three paths share the request accumulator and response encoder.

### Wire contract and limits

- Send the generated `contentType` with compact uploads, for example `application/vnd.rattle.compact.v1; schema=quality`. The schema must match the route. The name carries no field fingerprint. Give incompatible schemas new names and ship the matching producer.
- Supply a Boolean, an unsigned 16-bit code, and an unsigned 32-bit measurement. The producer checks types and bounds before sending. Filtering happens on the Worker. Extra object fields are omitted.
- Each little-endian 32-bit word carries the code in bits 0–15, the Boolean in bit 16, and the low 14 measurement bits in bits 17–30. Bit 31 signals a second little-endian word containing the remaining bits in the range 1–262,143. A missing, zero, or oversized extension or a partial word returns 400.
- `encode` reserves eight bytes per row. To reuse memory, call `encodeInto(rows, target)` with an ArrayBuffer-backed Uint8Array of at least that size. Both methods return a view covering the bytes used. Pass the view directly to fetch. Its underlying buffer may contain unused bytes. Wait for the upload to finish before reusing the target and discard partial writes after an exception.
- For JSONL, `application/x-ndjson` allows an optional UTF-8 charset. For gzip, send the compressed body as `application/gzip`. Leave Content-Encoding unset or use identity. Unsupported media types, encodings, and schema mismatches return 415.
- The JSONL row limit applies after decompression. Invalid gzip returns 400. An oversized row or more than 1 MiB of expanded gzip data returns 413. To change the 1 MiB default, pass a positive integer such as `{ maxExpandedBytes: 2097152 }` as the third argument to `transportWorker`. Plain JSONL and compact streams have no application-wide body cap in this example. Add authentication and request limits before public deployment.
