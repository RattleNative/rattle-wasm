# Rason Direct latency Worker

This experimental Worker uses [Rason Direct](https://github.com/relationalproof/rason/tree/73416344b413bd415e34b2e5bfaf83c8d30e5ee6) to read three typed fields per JSON Lines record. The [three-way comparison](../../bench/parsers.md) measures the same report with two Akashi scanners. The existing [reports Worker](../reports/README.md) keeps its specialized scanner.

## Build and run locally

Follow the [SDK setup](../../README.md#quick-start) and install the project dependencies. Set `RASON` to a Git checkout containing the pinned revision. The default path is `../rationalproof/rason` relative to this repository. The standalone build requires neither Akashi nor rustc.

```sh
export RASON=/path/to/rason
npm run build:rason
npm run bundle:rason
npx wrangler dev --local --config examples/rason/wrangler.jsonc
```

The bundle command performs a dry run. From a second terminal, send a record to the local Worker.

```sh
curl http://localhost:8787/http/latency --data-binary '{"cached":false,"status":200,"duration_ms":7}'
```

```json
{"records":1,"matched":1,"count":1,"sum":7,"min":7,"max":7}
```

[The build script](../../tools/rason.sh) extracts the pinned source with `git archive`, adds [the report](latency.rt) and the shared [line scanner](../json/batch.rt), and changes the temporary copy's maximum nesting depth from 127 to 64 to match Akashi. The original checkout stays untouched. The compiler emits one import-free Wasm module with four functions for operation selection, prefix processing, final aggregation, and validation.

## Input and ownership

- Send a POST to `/http/latency`. Each LF ends a record. A final unterminated record also counts.
- The first occurrence of each root key wins. A match requires the JSON boolean `cached == false`, an integer `status` from 200 through 299, and an unsigned 32-bit integer `duration_ms`. Invalid rows count toward `records` and contribute no measurements. An empty match set produces null extrema.
- [The adapter](http.js) reuses the [reports stream reader](../events/stream.js). Each line can contain up to 32,456 bytes before LF. A longer line returns 413. A request may span many windows. Only request-owned bytes and values survive an await.
- `npm run test:rason` also needs an [Akashi checkout](../../bench/parsers.md#reproduction). It exercises both Akashi controls, malformed input, duplicate keys, escapes, nested arrays and objects, arena reuse, fragmented reads, and concurrent local workerd requests. It runs separately from the default suite so other users can work without Rason.

The [grouped JSONL experiment](../../bench/groups/lines.md) uses Rason Direct for rows outside a specialized SIMD layout. Build and test it with `npm run test:groups:lines` from the repository root with both Rason and Akashi available.

## Scratch allocation

Use `rattle-wasm --optimize --arena` for the original build or `--optimize --arena-small` for the two-page variants. The SDK loads additional MIR for type layouts and reachable allocation routines. The [allocator hooks](../../backend/arena.rt) run entirely inside Wasm. OS services, native I/O, and a persistent heap remain unsupported.

| Purpose, end exclusive | `--arena` | `--arena-small` |
| --- | ---: | ---: |
| Reserved space and static data | 0–16,384 | 0–16,384 |
| Downward-growing stack | 16,384–65,536 | 16,384–65,536 |
| Scratch arena | 65,536–163,840 | 65,536–98,304 |
| Host window at `__input_base` | 163,840–196,608 | 98,304–131,072 |

Every exported call resets the arena cursor, including the first call after a trap. A reservation checks alignment and capacity and clears newly allocated bytes. The latest block can grow, shrink, or be released in place. Moving an older block copies its live prefix and leaves the old space occupied until reset. Fallible allocation returns an error on exhaustion. Infallible allocation can trap.

Keep scratch pointers inside a single synchronous call. Return owned scalar results or copy the output before reuse. These Workers never grow their initial memory. The other SDK profiles keep their existing memory sizes.

## Batch experiments

The [batch Worker](batch.js) combines two opt-in changes to the staged Direct parser. The ordinary Worker remains the baseline. Both expose the same HTTP route and report shape.

```sh
npm run bundle:rason:batch
npx wrangler dev --local --config examples/rason/wrangler.batch.jsonc
```

The dry run emits the combined bundle under `dist/rason-batch/`. For isolated builds, run `npm run build:rason:variants`. The build script appends small extensions to the Direct module in its temporary directory. It checks that the staged report calls the intended functions.

| Build flag | Output under `build/` | Change |
| --- | --- | --- |
| None | `rason.wasm` | One Direct decoder per row |
| `--cache` | `rason-cache.wasm` | Reuse header hints across rows in one call |
| `--numbers` | `rason-numbers.wasm` | Probe skipped root fields for compact integer arrays |
| `--both` | `rason-both.wasm` | Enable both paths |
| `--small` | `rason-small.wasm` | Keep both paths and use a two-page arena with bounded key allocation |
| `--mixed` | `rason-mixed.wasm` | Extend the two-page build to signed decimals and mixed arrays |

[The cache](cache.rt) borrows names and exact member prefixes only from the current immutable window. It creates a fresh parser cursor per row, checks the end of each document, and lets Rason compare the whole prefix before accepting a hit. A later call starts with empty slots even when the host reuses the input address.

[The integer scan](numbers.rt) checks 32 bytes at a time. Commas mark the start of the next integer. The scan rejects missing digits and leading zeros, carrying both conditions over block boundaries. A closing bracket commits the new cursor only after the entire array passes. The surrounding parser still checks the separator after the value. Whitespace inside the array, signs, fractions, exponents, mixed types, and unsupported shapes go through the ordinary skip operation from the original position. A late miss can scan a prefix twice. The standalone validator stays unchanged.

See the [batch measurements](../../bench/rason.md) before choosing a build. The fast path is specific to skipped fields. It provides no shortcut for decoding a requested array into application values.

## Two-page mixed Worker

```sh
npm run bundle:rason:mixed
npx wrangler dev --local --config examples/rason/wrangler.mixed.jsonc
```

This [separate Worker](mixed.js) has the same endpoint, 32,456-byte line limit, and 64-container depth limit. Rebuild older SDKs before using the new profile. See [the measurements](../../bench/mixed.md) for results on compact arrays and ordinary reports.

The two-page builds reserve 32 KiB of scratch. Geometric string growth could request more than that when a long key ends in an escape. [The key buffer helper](keys.rt) scans to the unescaped closing quote and reserves the encoded length once. JSON escape decoding cannot increase that byte count. Rason still checks the escape syntax and UTF-8. This bound depends on decoding one escaped key at a time in this report. Applications retaining several strings or other allocations need their own capacity analysis.

The [mixed scanner](mixed.rt) keeps the verified prefix from the integer probe. It resumes at the pending element and uses byte masks for digits, zeros, commas, minus signs, and decimal points. Each value can have one leading minus and one decimal point between digits. A carry across block boundaries tracks whether a decimal point is still allowed. A completed array advances past its closing bracket. Otherwise the scanner commits only through the last validated comma. Rason handles the pending element, including exponents, strings, objects, or nested arrays, before the SIMD loop can resume. This also preserves ordinary syntax errors for malformed elements.
