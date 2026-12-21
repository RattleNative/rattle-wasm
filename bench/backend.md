# Measuring the Wasm backend

**The backend passed 10× on all five prepared Akashi lookups.** The speedups were 15.22–22.52× over `ba63840` with Binaryen and 11.04–14.46× without it. Including JS conversion, four of the five cases cleared 10×. In local workerd, the same four GET routes gained 4.9–11.9% in throughput. The HTTP measurements show how little time a request can spend in lookup.

## What changed

The [memory backend](../backend/memory.rt) previously used address arguments, stack slots, and copies even for many short-lived values. It now keeps scalars in Wasm locals and passes small aligned aggregates using multi-value calls. The compiler retains real storage for addressable data and other layouts, skips unused frame setup, and omits provably redundant masks. Public exports still accept addresses. The router also enables [Binaryen](../tools/compile.sh) for inlining and other optimizations. Akashi source is unchanged.

| Module | Wasm bytes before → after | Static `memory.copy` sites before → after | Initial linear memory, both |
| --- | ---: | ---: | ---: |
| Pagination | 336 → 336 | 0 → 0 | None |
| Word count | 1,894 → 830 | 42 → 0 | 64 KiB |
| Grayscale | 2,032 → 667 | 40 → 0 | 128 KiB |
| Router | 20,247 → 4,128 | 548 → 15 | 64 KiB |

Copy counts come from emitted WAT before Binaryen. They count instructions in the module, irrespective of execution frequency. The new router is 8,241 bytes before Binaryen. Only the router uses that pass.

## Paired Node.js measurements

The [baseline build](baseline.sh) extracts the earlier backend from Git and compiles the same MIR with the same memory profile and WABT version. Both modules use the current JS adapter, including its short ASCII path handling. The [driver](backend.js) checks outputs, warms both variants, alternates order across 12 pairs of batches, and checks every batch checksum. Speedup is the ratio of median batch times per call. The [full results](results/backend.json) and the [run without Binaryen](results/backend-plain.json) include all samples.

Prepared calls reuse the path in Wasm memory and read the result pointer. Full calls include path encoding, lookup, and capture conversion. All times are nanoseconds per call.

| Path | Prepared before → after | Speedup | Full before → after | Speedup |
| --- | ---: | ---: | ---: | ---: |
| `/health` | 290 → 18.9 | 15.33× | 316 → 39.8 | 7.94× |
| `/users/42` | 569 → 30.9 | 18.41× | 614 → 54.5 | 11.27× |
| `/assets/css/app.css` | 646 → 36.9 | 17.52× | 690 → 64.7 | 10.66× |
| `/org/a/items/42` | 2,173 → 96.5 | 22.52× | 2,236 → 124.4 | 17.98× |
| `/missing` | 643 → 42.3 | 15.22× | 647 → 50.4 | 12.84× |

All 60 prepared pairs cleared 10×. The following cases include JS conversion. The 256-route workload rotates both the matching prefix and the capture. The [optional index](../examples/router/README.md#optional-route-index) selects a range in JS before calling Akashi on that range. Each prefix has its own first segment here. Shared prefixes will reduce the benefit.

| Workload | Before ns | After ns | Speedup |
| --- | ---: | ---: | ---: |
| 256 routes, linear | 19,269 | 1,190 | 16.19× |
| 256 routes, indexed | 524 | 111 | 4.72× |
| Pagination, identical Wasm control | 19.0 | 19.0 | 1.00× |
| Word count, 64 B | 751 | 168 | 4.48× |
| Word count, 16 KiB | 158,928 | 22,766 | 6.98× |
| Grayscale, 64 B | 420 | 91.5 | 4.59× |
| Grayscale, 16 KiB | 79,488 | 5,600 | 14.19× |

The [separate JS comparison](results/optimized-examples.json) includes input transfers and an owned output copy for grayscale. On 16 KiB inputs, word count took 23.0 µs in Wasm and 42.8 µs in JS. Grayscale took 6.05 µs in Wasm and 5.75 µs in JS. Different drivers have different loop and checksum costs. Compare variants within each run.

## Hono and end-to-end HTTP

In the [Node.js lookup comparison](results/optimized-lookup.json), 256 rotating hits took 110 ns each with the JS index and Wasm, 376 ns with Hono TrieRouter, and 1,197 ns with Hono RegExpRouter. That is 3.43× and 10.92× faster respectively. Linear Wasm took 1,210 ns. With just four routes, full Wasm lookup beat RegExpRouter on the parameter and wildcard hits and lost on the exact hit, multi-segment hit, and miss.

The [HTTP driver](run.py) rotated fresh local workerd processes. Each case used 12 clients, 2,000 warm-up requests, and 20,000 measured requests per round. The [client](load.go) verified each response. The [four-route run](results/paired-router-http.json) used six rounds and the [256-route run](results/paired-large-http.json) used eight. Both Wasm versions shared the same Fetch and JS adapter code. The larger workload enabled the index on both versions.

| Median requests/s | Earlier Wasm | Current Wasm | Hono RegExpRouter | Hono TrieRouter |
| --- | ---: | ---: | ---: | ---: |
| `/health` | 55,360 | 58,063 | 57,612 | — |
| `/users/42?tab=info` | 51,328 | 54,665 | 52,782 | — |
| `/assets/css/app.css` | 46,360 | 49,358 | 48,343 | — |
| `/org/a/items/42` | 43,689 | 48,869 | 48,223 | — |
| 256 rotating hits | 53,327 | 55,515 | 56,052 | 58,439 |

Current Wasm led RegExpRouter by 0.8–3.6% on the small table, winning four or five of six rounds per path. On 256 routes it trailed TrieRouter by 5.0% and won only one of eight rounds. Median p95 for that workload was 276 µs for current Wasm, 271 µs for earlier Wasm, and 268 µs for TrieRouter. Main-thread CPU time was 16.72, 17.49, and 15.81 µs/request respectively. These local results do not establish a general advantage on Cloudflare's edge.

| Median peak process RSS, MiB | Earlier Wasm | Current Wasm | Hono RegExpRouter | Hono TrieRouter |
| --- | ---: | ---: | ---: | ---: |
| Four routes | 178.17 | 178.01 | 169.97 | — |
| 256 routes | 114.20 | 113.28 | 99.14 | 105.14 |

Compare RSS within a row. The small suite runs four consecutive cases per process. The large suite runs one. RSS includes the runtime. In Node.js, the 256-route index retained about 19.1 KiB of JS heap plus a 64 KiB Wasm page. RegExpRouter retained 89.5 KiB and TrieRouter 320.6 KiB of JS heap. These heap estimates exclude native allocations. A smaller module and lower JS heap use did not deliver lower workerd peak RSS than Hono.

## Reproduce

Use the [SDK prerequisites](../README.md#quick-start), Akashi, Git history containing `ba63840`, Python 3, Go, Linux procfs, and rustc with `wasm32-unknown-unknown` for the lookup control. Run from the repository root. Choose an available CPU or omit `taskset`. The recorded machine used an AMD Ryzen AI Max+ 395, Node.js 26.13.1, Rattle `5584ef6`, Akashi sources matching `74d79b0`, Binaryen 125, Hono 5.0.3, and workerd 2026-12-16.

```sh
unset RATTLE_WASM_SDK
npm ci
npm run sdk
taskset -c 6 npm run bench:backend
taskset -c 6 node bench/backend.js --without-binaryen
taskset -c 6 node bench/examples.js
python3 bench/lookup/build.py
taskset -c 6 node --expose-gc bench/lookup/run.js
ROUNDS=6 COUNT=20000 CLIENTS=12 python3 bench/run.py --router --baseline
ROUNDS=8 COUNT=20000 CLIENTS=12 python3 bench/run.py --large --baseline
```

Results go to `build/{backend,backend-plain,examples,lookup,paired-router-http,paired-large-http}.json`. Run `npm run bench:backend` before either HTTP comparison to refresh both modules.
