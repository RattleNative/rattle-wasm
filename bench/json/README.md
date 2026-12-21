# SIMD structural indexing on Workers

The [indexed Rattle Worker](../../examples/json/README.md) beat Hono in all five rounds on 18 of the 21 inputs. This is a set of synthetic tests with several related event batches. It does not estimate the percentage of real workloads that will benefit.

The previous scanner fell behind on whitespace, nested arrays, and late escapes. The new scanner improved HTTP throughput over the previous version by **91.4%, 83.6%, and 41.4%** respectively. It beat Hono by **10.8%, 15.1%, and 16.3%** on the same inputs. Outside HTTP, it processed nested arrays 20.32× faster than the previous scanner and 2.58× faster than JS. No HTTP test showed a tenfold improvement.

## Tradeoffs

- **Event batches recovered.** On 256 valid events, the indexed Worker served 13,495 requests/s, up 17.1% over the previous scanner and 15.4% over Hono. Compared with Hono, main-thread CPU per request fell 14.0% and p95 latency fell from 1,030 to 912 µs. Malformed event batches also benefited, partly because JS throws on each parse failure.
- **Single documents still vary.** The small object and the single-digit array trailed Hono by 2.7% and 1.6% respectively. Compact sensor objects were within 1% of Hono. The indented version gained 4.2% in throughput, with slightly higher p95 latency.
- **Throughput can hide a latency cost.** On 256 arrays of readings, the indexed Worker served 36.9% more requests per second than Hono and used 28.5% less main-thread CPU per request. Its p95 was 1,832 µs versus 1,171 µs for Hono. A latency-sensitive service should test realistic arrival patterns and concurrency.
- **Memory stayed close to the previous scanner.** Median peak workerd RSS was 144.67 MiB, down 37.2% from Hono's 230.52 MiB. The three Wasm builds had overlapping RSS ranges. The measurements support a speed benefit from indexing, with no clear change in process memory relative to the previous scanner.

## HTTP throughput

Each cell shows median requests per second across five rounds. The percentage columns compare the indexed Worker with Hono and the previous scanner. The last column counts wins against Hono, then against the previous scanner.

| Input | Hono | JS | Akashi | Previous | Indexed | vs. Hono | vs. previous | Wins of 5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small object | 35,795 | 34,961 | 34,768 | 35,110 | 34,836 | -2.7% | -0.8% | 0 / 2 |
| numeric array | 23,573 | 22,950 | 9,401 | 23,124 | 23,190 | -1.6% | +0.3% | 0 / 2 |
| late syntax error | 20,510 | 19,809 | 9,805 | 26,625 | 26,604 | +29.7% | -0.1% | 5 / 2 |
| long string | 17,797 | 17,663 | 14,401 | 19,238 | 19,740 | +10.9% | +2.6% | 5 / 5 |
| signed readings | 23,772 | 23,034 | 14,374 | 26,255 | 26,893 | +13.1% | +2.4% | 5 / 5 |
| scientific notation | 25,843 | 25,059 | 16,819 | 27,121 | 27,861 | +7.8% | +2.7% | 5 / 5 |
| spaced readings | 23,495 | 22,838 | 14,034 | 13,599 | 26,031 | +10.8% | +91.4% | 5 / 5 |
| nested readings | 22,945 | 22,605 | 14,369 | 14,394 | 26,420 | +15.1% | +83.6% | 5 / 5 |
| late escape | 16,907 | 16,728 | 14,301 | 13,906 | 19,666 | +16.3% | +41.4% | 5 / 5 |
| sensor objects | 26,660 | 25,227 | 18,369 | 18,668 | 26,536 | -0.5% | +42.2% | 3 / 5 |
| pretty sensor objects | 20,974 | 21,305 | 14,102 | 12,429 | 21,858 | +4.2% | +75.9% | 5 / 5 |
| escaped UTF-8 | 21,162 | 21,603 | 24,820 | 25,061 | 27,495 | +29.9% | +9.7% | 5 / 5 |
| mismatched close | 18,207 | 18,510 | 24,664 | 24,872 | 29,319 | +61.0% | +17.9% | 5 / 5 |
| reading arrays | 10,129 | 10,115 | 4,183 | 13,819 | 13,864 | +36.9% | +0.3% | 5 / 3 |
| string IDs | 20,537 | 20,672 | 25,202 | 24,056 | 27,869 | +35.7% | +15.9% | 5 / 5 |
| events | 11,695 | 11,465 | 11,971 | 11,523 | 13,495 | +15.4% | +17.1% | 5 / 5 |
| events, 1 invalid | 11,480 | 11,272 | 12,011 | 11,337 | 13,277 | +15.7% | +17.1% | 5 / 5 |
| events, 4 invalid | 10,784 | 11,029 | 12,150 | 11,221 | 13,456 | +24.8% | +19.9% | 5 / 5 |
| events, 8 invalid | 10,257 | 10,220 | 12,099 | 11,329 | 13,501 | +31.6% | +19.2% | 5 / 5 |
| events, 16 invalid | 9,328 | 8,986 | 12,011 | 11,389 | 13,539 | +45.1% | +18.9% | 5 / 5 |
| events, 32 invalid | 7,913 | 7,907 | 11,854 | 11,459 | 13,508 | +70.7% | +17.9% | 5 / 5 |

### Latency and CPU

Each triplet lists Hono, the previous scanner, and the indexed Worker in that order. The p95 column gives the median of five per-round p95 values. CPU time covers the workerd main thread. The [raw HTTP measurements](../results/index-http.json) include all five implementations.

| Input | p95 µs | CPU µs/request | CPU vs. Hono |
| --- | ---: | ---: | ---: |
| small object | 388 / 419 / 406 | 25.48 / 26.07 / 26.31 | +3.3% |
| numeric array | 1,023 / 520 / 497 | 39.43 / 40.15 / 39.87 | +1.1% |
| late syntax error | 618 / 458 / 467 | 46.16 / 34.75 / 34.56 | -25.1% |
| long string | 695 / 685 / 615 | 52.93 / 48.43 / 47.21 | -10.8% |
| signed readings | 510 / 489 / 445 | 38.93 / 35.06 / 34.19 | -12.2% |
| scientific notation | 449 / 426 / 410 | 35.86 / 33.95 / 32.86 | -8.4% |
| spaced readings | 509 / 925 / 470 | 39.67 / 70.01 / 35.30 | -11.0% |
| nested readings | 515 / 845 / 471 | 40.47 / 65.91 / 34.71 | -14.2% |
| late escape | 757 / 1,050 / 652 | 55.95 / 68.03 / 47.14 | -15.7% |
| sensor objects | 485 / 735 / 481 | 35.16 / 50.87 / 35.28 | +0.4% |
| pretty sensor objects | 551 / 976 / 564 | 44.57 / 76.96 / 42.53 | -4.6% |
| escaped UTF-8 | 606 / 509 / 465 | 44.74 / 37.32 / 33.81 | -24.4% |
| mismatched close | 682 / 515 / 441 | 52.15 / 37.65 / 31.71 | -39.2% |
| reading arrays | 1,171 / 1,850 / 1,832 | 94.97 / 68.11 / 67.95 | -28.5% |
| string IDs | 636 / 534 / 453 | 46.28 / 39.00 / 33.34 | -28.0% |
| events | 1,030 / 1,057 / 912 | 81.92 / 83.20 / 70.41 | -14.0% |
| events, 1 invalid | 1,054 / 1,139 / 922 | 83.27 / 84.56 / 71.53 | -14.1% |
| events, 4 invalid | 1,087 / 1,130 / 913 | 89.15 / 85.37 / 70.79 | -20.6% |
| events, 8 invalid | 1,150 / 1,115 / 902 | 93.76 / 84.59 / 70.51 | -24.8% |
| events, 16 invalid | 1,265 / 1,288 / 892 | 103.31 / 84.03 / 70.12 | -32.1% |
| events, 32 invalid | 1,488 / 1,073 / 910 | 122.02 / 83.46 / 70.50 | -42.2% |

### Process memory

Each process ran all 21 inputs in table order. These are whole-process values in MiB.

| Worker | Median peak RSS | Peak RSS range | Median private memory at end |
| --- | ---: | ---: | ---: |
| Hono | 230.52 | 230.35–233.01 | 227.39 |
| Plain JS | 231.51 | 227.82–234.44 | 226.48 |
| Akashi | 144.24 | 144.07–144.95 | 140.43 |
| Previous | 145.05 | 144.66–145.84 | 141.32 |
| Indexed | 144.67 | 143.70–145.68 | 140.72 |

RSS includes workerd, V8, generated code, buffers, and the JS heap. Private memory sums private clean and dirty pages from Linux smaps_rollup. Allocation behavior, garbage collection, and input order can all affect the results. These measurements do not tell us how much memory a single request or a deployed isolate would use.

## Validation without HTTP

Median microseconds per call starting with UTF-8 bytes. JS time includes decoding and parsing. Wasm time includes copying input, calling the module, and reading the result. Ratios above one favor the indexed scanner.

| Input | Bytes | JS µs | Akashi µs | Previous µs | Indexed µs | JS / indexed | Previous / indexed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small object | 35 | 0.220 | 0.149 | 0.150 | 0.118 | 1.87× | 1.28× |
| numeric array | 4,097 | 6.369 | 63.243 | 1.043 | 1.034 | 6.16× | 1.01× |
| late syntax error | 4,098 | 12.976 | 63.391 | 1.046 | 1.043 | 12.44× | 1.00× |
| long string | 16,384 | 5.184 | 16.997 | 2.037 | 1.862 | 2.78× | 1.09× |
| signed readings | 4,143 | 4.069 | 31.937 | 1.056 | 1.045 | 3.89× | 1.01× |
| scientific notation | 4,033 | 7.020 | 23.992 | 1.440 | 1.398 | 5.02× | 1.03× |
| spaced readings | 4,910 | 4.215 | 34.215 | 34.557 | 2.272 | 1.86× | 15.21× |
| nested readings | 4,145 | 4.028 | 32.026 | 31.704 | 1.560 | 2.58× | 20.32× |
| late escape | 16,384 | 7.928 | 16.974 | 17.494 | 1.880 | 4.22× | 9.31× |
| sensor objects | 3,533 | 7.071 | 20.826 | 20.461 | 4.590 | 1.54× | 4.46× |
| pretty sensor objects | 7,150 | 8.021 | 31.930 | 39.470 | 7.755 | 1.03× | 5.09× |
| escaped UTF-8 | 3,092 | 3.889 | 6.664 | 6.058 | 3.596 | 1.08× | 1.68× |
| mismatched close | 3,092 | 7.981 | 6.607 | 5.990 | 2.181 | 3.66× | 2.75× |
| reading arrays | 22,587 | 43.139 | 175.539 | 10.018 | 9.647 | 4.47× | 1.04× |
| string IDs | 3,072 | 14.740 | 6.261 | 6.799 | 2.141 | 6.89× | 3.18× |
| events | 9,704 | 40.591 | 40.820 | 37.455 | 28.869 | 1.41× | 1.30× |
| events, 1 invalid | 9,704 | 42.743 | 38.548 | 40.146 | 29.010 | 1.47× | 1.38× |
| events, 4 invalid | 9,704 | 48.950 | 36.929 | 38.503 | 28.959 | 1.69× | 1.33× |
| events, 8 invalid | 9,704 | 56.821 | 36.942 | 37.639 | 29.097 | 1.95× | 1.29× |
| events, 16 invalid | 9,704 | 71.520 | 38.096 | 37.660 | 29.016 | 2.46× | 1.30× |
| events, 32 invalid | 9,704 | 106.750 | 36.903 | 39.362 | 29.218 | 3.65× | 1.35× |

## Reproduce

Use the [SDK and Akashi setup](../../examples/json/README.md), Python 3, Go, and Linux procfs. Run `npm run bench:json` for the four current implementations. Run `npm run bench:json:paired` to include the previous scanner. The paired run needs Git history containing `29364f5`. The recorded run used these commands from the repository root.

```sh
npm run build:json
bash tools/json.sh --reference
bash tools/json.sh --baseline
taskset -c 6 node bench/json/kernels.js --baseline
WORKERD_CPUS=4-7 ROUNDS=5 COUNT=3000 CLIENTS=12 taskset -c 8-15 python3 bench/run.py --json --baseline
```

### What changed

- **Hono** uses [two Hono 5.0.3 POST routes](hono.js). **JS** uses the same Fetch adapter as Wasm. Both [decode UTF-8 and call JSON.parse](validate.js). Each batch gets one decode followed by a parse per row when UTF-8 is well formed.
- **Akashi** delegates every document to the original validator. **Previous** rebuilds the [first SIMD scanner](scan.md) from Git revision `29364f5`. **Indexed** uses [block-local structural masks](../../examples/json/README.md#how-the-scanner-decides) and recognizes numeric arrays with whitespace, including arrays nested in larger documents. It also has a short ASCII string path. The comparison measures these changes together.
- The three Wasm builds share the compiler, optimization flags, Fetch adapter, binding, line splitter, and one-page memory profile. The optimized modules were 10,392 bytes for Akashi, 12,710 bytes for the previous scanner, and 15,783 bytes for the indexed scanner.
- All Workers use the same bounded body reader. They return a validity result or counts. The JS controls build parsed objects and discard them. Consumers that need the parsed values should measure that additional work. The [tests](../../test/json.test.js) cover Akashi's stricter nesting and surrogate rules.

### Inputs and sampling

The [fixtures](cases.js) use the same 768 signed readings in dense, spaced, and nested arrays. The separate numeric array has 2,048 one-digit numbers. The scientific notation input has 384 values. The two 16 KiB strings differ in whether the final bytes include an escape. The sensor inputs contain 32 objects with escaped names, booleans, and numeric arrays. They differ only in formatting. The UTF-8 document contains escaped quotes, newlines, and non-ASCII text. The invalid variant ends in the wrong closing delimiter.

Each batch has 256 records. The event batches have exactly 9,704 bytes. Each malformed row changes only the last byte, replacing `}` with `]`. The number of malformed rows ranges from zero to 32.

The [Node.js driver](kernels.js) rotates four implementations, discards four warm-up batches, and records 12 samples per implementation. Samples average 20,000 calls for the small object or 256 for every other input. The [raw kernel samples](../results/index-kernels.json) list JS, Akashi, indexed, and previous in that order.

The [HTTP driver](../run.py) starts a fresh workerd process per implementation in each of five rounds. Each runs in every launch position once. For each input, 12 concurrent clients send 2,000 warm-up requests followed by 3,000 timed requests over loopback. The [Go client](../load.go) checks each status and entire body, including both expected HTTP 400 responses.

The run used an AMD Ryzen AI Max+ 395, Linux 7.3.8, Node.js 26.13.1, workerd 2026-12-16, Go 1.27.3, Rattle `5584ef617`, Akashi sources matching `74d79b0`, and Binaryen 125. CPU affinity limits scheduling, but the host was shared. Treat small differences and inconsistent wins as inconclusive. These results cover warm local instances. They do not measure edge latency, billing, or cold starts.
