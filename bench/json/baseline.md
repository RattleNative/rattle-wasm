# Original JSON validation benchmark

This report describes commit `ae6e9eb`. Use that revision to reproduce its three implementations and eleven fixtures. See the [current scanner comparison](README.md) for results with the SIMD document scanner and a matched Akashi control.

The [direct Rattle Worker](../../examples/json/README.md) served **17.6% more requests per second than Hono** on batches of 256 string IDs and **26.6% more** on batches with 32 malformed events. It won all six rounds against both Hono and plain JavaScript in these two cases. For fully valid sensor events, Hono served 11,192 requests per second and Wasm served 9,740. For a single numeric array, Wasm throughput fell 55.7% below Hono. None of the workloads showed a tenfold speedup.

## Choosing a workload

Use the batch path when the application only needs validity and counts. A batch crosses the JS/Wasm boundary once. Event validation stayed close to 45 µs in Wasm as failures rose from zero to 32. JavaScript went from 40 to 109 µs. Its parser constructs values and throws on each malformed record. The test does not isolate the cost of exceptions. When the application needs parsed objects anyway, include that work in a new comparison.

On this HTTP test, Wasm first beat both controls consistently at 16 malformed events out of 256 (6.25%). Throughput improved 7.0% over Hono there, but p95 latency rose 21.3%. At 32 failures (12.5%), Wasm reduced p95 by 15.9% and main-thread CPU time by 21.5% relative to Hono. The crossover depends on the input and runtime.

For single documents, keep the JS path when its validation rules fit. The numeric array took 63 µs in Wasm and 7.3 µs in JS even without HTTP. That gap makes token scanning and numeric validation better targets for investigation than routing. The small object also shows why kernel timings alone can mislead. Saving 0.058 µs per call did not improve HTTP throughput.

## Local HTTP

Each row gives median requests per second. Wins count rounds in which Wasm served more requests per second than the named control. Percentage changes compare medians.

| Input | Hono | Plain JS | Wasm | vs. Hono | vs. JS | Wins vs. Hono / JS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| small object | 31,231 | 31,141 | 28,982 | -7.2% | -6.9% | 1 / 2 |
| numeric array | 20,303 | 20,600 | 8,985 | -55.7% | -56.4% | 0 / 0 |
| late syntax error | 18,872 | 19,070 | 8,929 | -52.7% | -53.2% | 0 / 0 |
| long string | 16,579 | 16,698 | 11,958 | -27.9% | -28.4% | 0 / 0 |
| string IDs | 18,197 | 18,718 | 21,394 | +17.6% | +14.3% | 6 / 6 |
| events | 11,192 | 11,244 | 9,740 | -13.0% | -13.4% | 1 / 2 |
| events, 1 invalid | 10,687 | 10,727 | 9,833 | -8.0% | -8.3% | 0 / 0 |
| events, 4 invalid | 10,399 | 10,485 | 9,613 | -7.6% | -8.3% | 1 / 1 |
| events, 8 invalid | 9,894 | 9,454 | 9,726 | -1.7% | +2.9% | 2 / 3 |
| events, 16 invalid | 9,012 | 8,785 | 9,639 | +7.0% | +9.7% | 6 / 6 |
| events, 32 invalid | 7,664 | 7,407 | 9,700 | +26.6% | +31.0% | 6 / 6 |

Times are in microseconds per request. Each triplet lists Hono, plain JS, then Wasm. The p95 column gives the median of the six per-round p95 values. CPU time covers the workerd main thread only.

| Input | p95 latency | Main-thread CPU |
| --- | ---: | ---: |
| small object | 422 / 427 / 544 | 29.58 / 29.66 / 31.82 |
| numeric array | 1,219 / 1,227 / 1,796 | 45.88 / 45.27 / 107.64 |
| late syntax error | 658 / 647 / 1,777 | 49.87 / 49.05 / 108.03 |
| long string | 834 / 732 / 1,569 | 57.13 / 56.69 / 80.30 |
| string IDs | 711 / 662 / 626 | 52.40 / 50.85 / 44.15 |
| events | 1,183 / 1,364 / 1,441 | 85.93 / 85.46 / 99.10 |
| events, 1 invalid | 1,227 / 1,152 / 1,418 | 89.66 / 89.43 / 98.10 |
| events, 4 invalid | 1,302 / 1,273 / 1,685 | 92.64 / 91.75 / 100.31 |
| events, 8 invalid | 1,252 / 1,435 / 1,312 | 97.49 / 101.84 / 99.00 |
| events, 16 invalid | 1,350 / 1,616 / 1,637 | 107.18 / 110.08 / 99.96 |
| events, 32 invalid | 1,810 / 2,006 / 1,522 | 126.58 / 130.67 / 99.35 |

## Process memory

Each row covers all eleven inputs in a single process per round. Values are medians in MiB.

| Worker | Peak RSS | Private memory at end |
| --- | ---: | ---: |
| Hono | 233.07 | 229.69 |
| Plain JS | 232.61 | 228.81 |
| Wasm | 142.79 | 138.09 |

Peak RSS includes workerd, V8, compiled code, buffers, and the JS heap. Private memory sums private clean and dirty pages in Linux smaps_rollup. These measurements depend on allocation patterns, garbage collection, and how long the process runs. They do not measure a single isolate, a single request, or memory billed on Cloudflare. The Wasm module starts with one 64 KiB linear memory page.

## Validation without HTTP

The Node.js test starts with a byte array. Times include JS decoding and parsing or the copy into Wasm, the call, and reading the result. Each row reports median microseconds per call and the ratio of JS time to Wasm time. Higher ratios favor Wasm.

| Input | Bytes | JS µs | Wasm µs | JS / Wasm |
| --- | ---: | ---: | ---: | ---: |
| small object | 35 | 0.216 | 0.158 | 1.37× |
| numeric array | 4,097 | 7.260 | 62.992 | 0.12× |
| late syntax error | 4,098 | 11.664 | 63.083 | 0.18× |
| long string | 16,384 | 5.467 | 17.854 | 0.31× |
| string IDs | 3,072 | 14.308 | 8.717 | 1.64× |
| events | 9,704 | 40.279 | 45.141 | 0.89× |
| events, 1 invalid | 9,704 | 45.669 | 45.260 | 1.01× |
| events, 4 invalid | 9,704 | 48.437 | 44.931 | 1.08× |
| events, 8 invalid | 9,704 | 56.945 | 45.399 | 1.25× |
| events, 16 invalid | 9,704 | 72.299 | 45.163 | 1.60× |
| events, 32 invalid | 9,704 | 109.079 | 44.993 | 2.42× |

## What the comparison measures

The [fixtures](cases.js) cover a small sensor object, 2,048 one-digit numbers, the same array with a trailing comma, a string of 16,382 ASCII characters, 256 quoted string IDs, and six batches of 256 sensor events. Every event batch has the same 9,704 bytes. For the invalid rows, we replace the final `}` with `]` at regular intervals. At 32 failures, every eighth row fails on the last byte. This controls for record size and early exits. Actual traffic can have different error positions and distributions.

- [Hono](hono.js) uses Hono 5.0.3 with two POST routes. [Plain JS](plain.js) uses the same Fetch adapter as the [Wasm Worker](../../examples/json/README.md). All three use the same bounded request reader.
- Both JS controls use [fatal UTF-8 decoding and JSON.parse](validate.js). They decode the entire batch once, split with `indexOf`, and parse each row. Malformed UTF-8 triggers a per-row decoding fallback. The timed inputs all have valid UTF-8.
- Wasm makes one call for the whole batch. Rattle finds newlines with SIMD and validates each slice without building JS objects. It returns two counts and the first invalid line number. All three variants return the same HTTP status and response bytes on these inputs. Akashi also enforces a depth limit of 64 and rejects unpaired surrogate escapes. The [tests](../../test/json.test.js) cover those differences.

The [Node.js driver](kernels.js) alternates execution order, discards two warm-up batches, and records twelve samples per implementation. Each sample averages 20,000 calls on the small object or 256 calls on the other inputs. The [raw samples](../results/json-kernels.json) list JS first and Wasm second.

The [HTTP driver](../run.py) starts a fresh workerd process for each implementation in each of six rounds. Launch order rotates, with each implementation in each position twice. Within a process the inputs run in table order. For each input, 12 clients send a total of 2,000 warm-up and 5,000 timed requests over loopback. The [Go client](../load.go) reads and checks the status and entire body on every response, including expected HTTP 400 responses. The [HTTP data](../results/json-http.json) include all six rounds.

## Reproduce

Use the [SDK and Akashi setup](../../examples/json/README.md), Python 3, Go, and Linux procfs. Run `npm run bench:json` for the default settings. These commands reproduce the sample counts and CPU affinity used here.

```sh
npm run build:json
taskset -c 6 node bench/json/kernels.js
WORKERD_CPUS=4-7 ROUNDS=6 COUNT=5000 CLIENTS=12 taskset -c 8-15 python3 bench/run.py --json
```

The machine had an AMD Ryzen AI Max+ 395 running Linux 7.3.8. The run used Node.js 26.13.1, workerd 2026-12-16, Go 1.27.3, Rattle `5584ef617`, Akashi sources matching `74d79b0`, and Binaryen 125. The optimized module was 11,130 bytes. Other jobs ran on this host. CPU affinity limits scheduling but does not reserve cores. Treat small differences and inconsistent wins as inconclusive. These are local measurements with warm instances. They do not predict edge latency or cold starts.
