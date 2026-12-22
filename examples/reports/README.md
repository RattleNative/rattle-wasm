# Compile-time JSON Lines reports

Declare one or more filters and a reduction in Rattle. The [event_schema! macro](../events/schema.rt) generates a matcher for each report. The [Worker](worker.js) resolves the report and its operation at startup. All seven reports share one Wasm instance and one 64 KiB page.

| POST endpoint | Required root fields | Reduction | Declaration |
| --- | --- | --- | --- |
| `/events` | `ok` is true | Sum `value` | [events.rt](../events/events.rt) |
| `/cache/misses` | `cached` is false | Sum `response_bytes` | [misses.rt](misses.rt) |
| `/http/errors` | `status` is 500–599 | Sum `duration_ms` | [errors.rt](errors.rt) |
| `/http/uncached-errors` | `status` is 500–599 and `cached` is false | Count rows | [outages.rt](outages.rt) |
| `/http/fastest` | `status` is 200–299 | Minimum `duration_ms` | [fastest.rt](fastest.rt) |
| `/http/slowest-uncached` | `cached` is false and `status` is 200–299 | Maximum `duration_ms` | [slowest.rt](slowest.rt) |
| `/http/latency` | `cached` is false and `status` is 200–299 | Count, sum, minimum, and maximum of `duration_ms` | [latency.rt](latency.rt) |

The [field endpoint](../events/README.md#api-contract) remains available. Each report returns `records` for all input lines, `matched` for qualifying rows, and the requested result fields.

- `count` equals `matched`. A qualifying row needs only the filter fields.
- `sum`, `min`, and `max` also require a valid unsigned value in the specified field.
- With no matches, `count` and `sum` return zero. Both `min` and `max` return JSON `null`. Zero is a valid measurement.

## One-pass statistics

Use `stats` to compute four results over the same measurements in one scan.

```rust
#![dialect(Rattle)]

crate::event_schema!(b"cached" == false && b"status" in 200..=299, stats b"duration_ms");
```

Each matching row must have a valid `duration_ms`. A missing or invalid reading contributes to `records` only. The `count` and `matched` values are identical. A standalone `count` rule with the same predicates would also include rows without a duration.

```sh
printf '%s\n' '{"cached":false,"status":200,"duration_ms":37}' '{"cached":false,"status":201}' '{"cached":false,"status":299,"duration_ms":7}' |
  curl -sS --data-binary @- http://localhost:8787/http/latency
```

The result is `{"records":3,"matched":2,"count":2,"sum":44,"min":7,"max":37}`. If no measurements qualify, the sum and counts are zero except for `records`, which still reflects the input. Both extrema are `null`.

## Optional hybrid scanner

The [hybrid Worker](hybrid.js) keeps the same [routes](http.js), schema declarations, line limits, and single 64 KiB memory. It uses the numeric SIMD routines shared with the Rason experiments. Building this Worker only needs the usual Akashi and SDK prerequisites. The standalone Rason checkout is needed for the comparative benchmark.

```sh
npm run build:reports:hybrid
npm run bundle:reports:hybrid
npx wrangler dev --local --config examples/reports/wrangler.hybrid.jsonc
```

The dry run writes `dist/reports-hybrid/`. To compile your own report modules, use `bash tools/json.sh --schemas-hybrid build/custom.wasm path/to/rule.rt`. The original `--schemas` mode and Wrangler entry stay available.

Akashi still matches fields, validates the outer structure, and checks the depth limit before entering an array. The [shared scans](../json/runs.rt) recognize compact runs of unsigned integers or signed decimals. A complete array consumes the closing bracket. A partial run hands the remaining input to the next scanner after the last verified comma. The numeric scanner handles whitespace and exponents while looking for the closing bracket. A trailing comma still requires a value, even if the rest of the array contains several blocks of spaces.

The [scanner](../json/scan.rt) also checks short literal runs using eight-byte loads. Every match includes a comma and consumes only the bytes of that token and separator. The last element stays with the ordinary parser. See the [four-way comparison](../../bench/hybrid.md) for workloads that benefit and cases where the original scanner remains faster.

## Run locally

Follow the [event Worker setup](../events/README.md#run-locally). Run these commands from the repository root.

```sh
npm run test:events
npm run bundle:reports
npm run dev:reports
```

The bundle command only performs a dry run. From another terminal, send some JSON Lines.

```sh
printf '%s\n' '{"cached":false,"response_bytes":1500}' '{"cached":true,"response_bytes":200}' |
  curl -sS --data-binary @- http://localhost:8787/cache/misses

printf '%s\n' '{"status":500,"duration_ms":17}' '{"duration_ms":25,"status":599}' '{"status":600,"duration_ms":100}' |
  curl -sS --data-binary @- http://localhost:8787/http/errors
```

The first request returns `{"records":2,"matched":1,"sum":1500}`. The second returns `{"records":3,"matched":2,"sum":42}`.

Try a count with one cached response and one response without a duration.

```sh
printf '%s\n' '{"status":500,"cached":true}' '{"status":503,"cached":false}' |
  curl -sS --data-binary @- http://localhost:8787/http/uncached-errors
```

The response is `{"records":2,"matched":1,"count":1}`.

## Add a report

Create `examples/reports/orders.rt` with a single declaration.

```rust
#![dialect(Rattle)]

crate::event_schema!(b"paid" == true && b"refunded" == false, max b"total_cents");
```

Add `"/orders/paid": "orders"` to the object passed to `createWorker` in [worker.js](worker.js). Rebuild with `npm run build:reports`. The build includes every `.rt` file in this directory. Each filename stem becomes a module name. Choose a lowercase Rattle identifier starting with a letter, using only lowercase ASCII letters, digits, and underscores. Avoid names already used by Akashi and the support modules.

To compile selected declarations outside this directory, pass their paths explicitly.

```sh
bash tools/json.sh --schemas build/custom.wasm examples/reports/misses.rt examples/reports/errors.rt
```

The build always includes the original event exports. The [binding](../events/binding.js) exposes `bindEvents(module).schema("misses")` for direct calls. A missing export or a route that would replace `/events` or `/field` fails at Worker initialization. The `--schemas-generic` and `--schemas-raw` modes accept the same arguments and produce the control and unoptimized test modules.

## Supported rules

- Use `b"key" == true`, `b"key" == false`, or `b"key" in 500..=599`. A numeric range must be ordered and fit in u32. Use unsuffixed decimal bounds.
- Join up to 31 predicates with `&&`. All must match. The first decoded occurrence of each root key wins, in any order. Later duplicates cannot repair a failed check.
- Choose one reduction per module. Use `count` alone or give `sum`, `min`, `max`, or `stats` a field name such as `max b"duration_ms"`.
- All names must be distinct, nonempty printable ASCII byte strings without double quotes or backslashes. JSON input keys may include Unicode escapes. A dot has no path semantics.
- Range filters and numeric reductions require canonical unsigned integer tokens in the u32 range. A decimal, exponent, negative sign, or quoted number disqualifies the row.

## Execution and streaming

The Rattle frontend computes the minimum row length, key masks, and first eight bytes of each quoted key and colon. Longer names require an exact suffix check. The matcher tracks accepted predicates in a u32 bit mask. The general scanner reserves the high bit to record rejection. The matcher [validates nested members](../events/README.md) without discarding earlier root fields. Both scanners validate each contributing record through the final byte. A line over 32,456 bytes cancels the upload and returns 413 even if its filter would fail.

Each custom module exports `operation`, `prefix`, and `aggregate`. The [binding](../events/binding.js) reads the operation code once when registering the route. The original event module keeps its sum-only interface. Each scalar call returns two counts and a numeric result. For `stats`, the five result words hold the record count, match count, sum, minimum, and maximum. The binding reads them from key scratch to keep the input descriptor intact. A prefix call also returns the number of complete bytes consumed. The binding uses the match count to distinguish an empty minimum or maximum from a real zero.

The [stream reader](../events/stream.js) uses a request-local window capped at 32,457 bytes. For a small declared length, it [starts with a smaller buffer](../../bench/events/boundary.md) and grows once if needed. It adds sums with `BigInt` to preserve the exact decimal output, adds match counts, and merges extrema only from windows with matches. No request holds a Wasm view across an asynchronous read.

See the [differential and workerd tests](../../test/reports.test.js), [scalar benchmarks](../../bench/events/reductions.md), [one-pass results](../../bench/events/stats.md), and [nested uploads on Cloudflare and Node.js](../../bench/events/nested.md).
