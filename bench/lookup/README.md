# Where route lookup spends time

This study describes the earlier backend. See the [follow-up measurements](../backend.md) for the updated backend, JS adapter, and end-to-end comparisons.

**Prioritize the Rattle Wasm backend for small tables.** The same Akashi lookup compiled through the rustc compatibility path ran much faster in the same Wasm engine. For larger tables, use an index before spending time on the scan loop. Akashi already has a [radix tree](https://github.com/relationalproof/akashi/blob/74d79b03fa2d20912eece099c9df1e67c092145b/src/router.rt). The direct example currently compiles only the linear leaf lookup.

## Local HTTP results

The [six-round workerd run](../results/large-http.json) rotated launch order across three Workers. Each handled 2,000 warm-up and 20,000 measured GETs with 12 clients. The workload cycles through 256 distinct first segments with one parameter each, such as `/r0255/42`. The [client](../load.go) checks every response. All Workers share the Fetch handler and return identical JSON.

| Router | Requests/s | p95 µs | Main-thread CPU µs/request | Startup RSS MiB | Peak RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hono RegExpRouter | 33,337 | 591 | 27.69 | 62.90 | 101.83 |
| Hono TrieRouter | 33,533 | 502 | 27.60 | 63.16 | 107.59 |
| Indexed MIR | 32,099 | 518 | 28.93 | 62.46 | 113.86 |

These are medians. The three throughput ranges overlap. For example, indexed MIR varied from 28,978 to 43,422 requests/s on this shared machine. The results do not establish an HTTP win. Peak RSS includes the runtime and garbage collection. It cannot measure live route storage alone.

## Warm lookup in Node.js

The [driver](run.js) checks handler IDs and capture bytes, warms each variant, then rotates the order of seven batches. Values are median batch averages in nanoseconds per call. The [raw results](../results/lookup.json) include batch counts, timings, memory samples, and toolchain versions. Each fixed path repeats within a batch. Rotating hits visit every ID once per 256 requests with varying capture strings.

| Workload | RegExpRouter | TrieRouter | Linear MIR | Indexed MIR |
| --- | ---: | ---: | ---: | ---: |
| 4 routes, /health | 19 | 169 | 414 | 558 |
| 4 routes, /users/42 | 78 | 167 | 637 | 647 |
| 4 routes, /org/a/items/42 | 126 | 532 | 2,777 | 2,349 |
| 256 routes, first hit | 2,271 | 354 | 643 | 730 |
| 256 routes, last hit | 2,539 | 340 | 45,456 | 722 |
| 256 routes, miss | 396 | 124 | 45,397 | 124 |
| 256 routes, rotating hits | 1,961 | 629 | 21,403 | 689 |

These columns include returning the ID and raw capture to JS. The MIR columns include encoding the path and reading the result. The [optional JS index](../../examples/router/README.md#optional-route-index) filters candidates by the first segment before invoking Wasm. The 256-route fixture is favorable to this index. A common prefix such as `/api` on every route eliminates its benefit. No HTTP work occurs in this test.

### Isolating code generation and indexing

The next measurements reuse path bytes in Wasm memory and leave the result there. They include the JS-to-Wasm call. Compare the linear columns to evaluate implementation costs. Compare the two rustc columns to isolate the lookup algorithm within one compiler.

| Prepared input | Linear MIR ns | Linear rustc ns | Tree rustc ns |
| --- | ---: | ---: | ---: |
| 4 routes, /health | 337 | 9 | 9 |
| 4 routes, /users/42 | 595 | 12 | 12 |
| 4 routes, /org/a/items/42 | 2,568 | 46 | 46 |
| 256 routes, first hit | 490 | 28 | 38 |
| 256 routes, last hit | 44,843 | 739 | 35 |
| 256 routes, miss | 45,574 | 652 | 33 |

The [control](control.rs) builds both a vector and a depth-64 tree once. It uses the [pinned source transformations](../../tools/build.py) on Akashi's router and parser, rustc optimization level 3, and wasm32 layouts. The MIR module uses Rattle core, x86-64 layouts, address-passed arguments, and stack slots for locals. The gap includes differences in library code, layouts, optimization, and calling convention. These timings cannot assign the entire difference to one instruction or to the Wasm engine.

The [follow-up experiment](../backend.md#paired-nodejs-measurements) implements direct scalar calls, Wasm locals, and inlining. It separates prepared lookup from full JS conversion and HTTP.

## Memory

For each variant the driver estimates incremental JS heap with 32 live routers after forced garbage collection, reporting the median of five samples. Instances share source fixtures and compiled code. Linear memory capacity is reported separately.

| 256 routes | Retained JS heap per router, KiB | Wasm capacity per instance, KiB |
| --- | ---: | ---: |
| RegExpRouter | 88.3 | 0 |
| TrieRouter | 320.6 | 0 |
| Linear MIR | 2.8 | 64 |
| Indexed MIR | 19.7 | 64 |

For four routes RegExpRouter retained about 2.75 KiB. Indexed MIR retained about 3.0 KiB plus its 64 KiB page. The compact profile halves the original linear memory capacity. The JS heap estimate excludes native engine allocations, shared code, and startup costs. These numbers cannot predict Worker RSS or isolate limits.

## Reproduce

Run from the repository root after [SDK setup](../../README.md#quick-start). The lookup control requires Python, Akashi, and rustc with the wasm32-unknown-unknown target. The HTTP run requires Akashi, Go, Python, and Linux procfs. The recorded Node.js run used CPU 6. Select an available CPU or omit taskset on another machine.

```sh
taskset -c 6 npm run bench:lookup
ROUNDS=6 COUNT=20000 CLIENTS=12 npm run bench:large
```

Results go to `build/lookup.json` and `build/large-http.json`.
