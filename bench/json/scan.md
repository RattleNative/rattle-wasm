# First SIMD JSON scanner on Workers

This study describes commit `29364f5`. Check out that revision to reproduce the 17 fixtures and the original scanner. The [structural indexing study](README.md) compares it with the current Worker in the same run.

The strongest result on valid input was a batch of 256 reading arrays. The [Rattle scanner](../../examples/json/README.md) served **13,864 requests/s** in local workerd, up **34.5% over Hono** and **231.7% over the original Akashi validator** built with the same compiler. It beat both controls in all eight rounds. Relative to Hono, main-thread CPU time fell 27.1% and p95 latency fell from 2,131 to 1,828 µs.

## Where the speedup applies

- **Dense numeric data.** On one 4,097-byte array, validation took 1.04 µs in Wasm, 6.35 µs in JS, and 62.52 µs in the Akashi control. The scanner improved validation time by 60.15× over Akashi. HTTP throughput rose 2.45× over Akashi and was within 1% of Hono. Signed readings and scientific notation showed HTTP gains of 11.9% and 9.3% over Hono.
- **Invalid input.** The single array with a trailing comma was the only kernel over 10× faster than JS (11.02×). The HTTP gain over Hono was 29.5%. No HTTP case reached 10×. The JS parser throws on each malformed document.
- **Fallback.** With spaces between readings or an extra array level, the scanner delegates to Akashi. Both cases lost about 38% of throughput relative to Hono. A late escape in a long string forced a second scan and lost 16.2% relative to Hono.
- **Other batches.** Akashi beat the scanner on all six event workloads, including a 5.6% scanner regression on fully valid events. For the batch with 32 malformed events, the scanner beat Hono by 43.1%, but the Akashi control was faster still. The scanner cannot take credit for that win. Use the control for event-only validation when Akashi's rules are required.

Median peak workerd RSS was 144.60 MiB for the scanner and 228.74 MiB for Hono, a 36.8% difference across the entire suite. The Akashi control used 143.82 MiB. The scanner's specific benefit is faster validation on supported inputs. The two Wasm builds had similar memory usage.

## HTTP throughput

Medians in requests per second. The last three columns compare scanner throughput against Hono and the Akashi control. Wins count rounds in which the scanner beat Hono and rounds in which it beat Akashi, in that order.

| Input | Hono | Plain JS | Akashi | Scanner | vs. Hono | vs. Akashi | Wins out of 8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| small object | 34,669 | 34,732 | 34,941 | 33,414 | -3.6% | -4.4% | 3 / 3 |
| numeric array | 23,354 | 22,982 | 9,453 | 23,190 | -0.7% | +145.3% | 3 / 8 |
| late syntax error | 20,234 | 20,102 | 9,857 | 26,203 | +29.5% | +165.8% | 8 / 8 |
| long string | 17,636 | 18,016 | 14,168 | 19,393 | +10.0% | +36.9% | 8 / 8 |
| signed readings | 23,553 | 23,102 | 14,345 | 26,353 | +11.9% | +83.7% | 7 / 8 |
| scientific notation | 25,286 | 24,931 | 16,728 | 27,636 | +9.3% | +65.2% | 8 / 8 |
| spaced readings | 22,454 | 22,252 | 13,833 | 13,716 | -38.9% | -0.8% | 0 / 2 |
| nested readings | 23,225 | 22,783 | 14,342 | 14,319 | -38.3% | -0.2% | 0 / 4 |
| late escape | 16,802 | 16,867 | 14,369 | 14,083 | -16.2% | -2.0% | 0 / 0 |
| reading arrays | 10,306 | 10,522 | 4,179 | 13,864 | +34.5% | +231.7% | 8 / 8 |
| string IDs | 20,348 | 21,238 | 25,287 | 24,598 | +20.9% | -2.7% | 8 / 2 |
| events | 11,664 | 11,667 | 11,943 | 11,277 | -3.3% | -5.6% | 0 / 0 |
| events, 1 invalid | 11,222 | 11,273 | 12,026 | 11,326 | +0.9% | -5.8% | 4 / 0 |
| events, 4 invalid | 10,664 | 10,868 | 11,988 | 11,434 | +7.2% | -4.6% | 8 / 0 |
| events, 8 invalid | 10,169 | 10,257 | 12,082 | 11,419 | +12.3% | -5.5% | 8 / 0 |
| events, 16 invalid | 9,202 | 9,368 | 11,999 | 11,397 | +23.8% | -5.0% | 8 / 0 |
| events, 32 invalid | 7,897 | 7,985 | 12,011 | 11,301 | +43.1% | -5.9% | 8 / 0 |

### Latency and CPU

Each pair lists Hono first and the scanner second. Latencies are medians of the per-round p95 values. CPU time covers the workerd main thread. See the [raw HTTP measurements](../results/scan-http.json) for all four variants.

| Input | p95 µs | CPU µs/request | CPU change |
| --- | ---: | ---: | ---: |
| small object | 438 / 464 | 26.04 / 26.59 | +2.1% |
| numeric array | 1,073 / 522 | 39.61 / 39.93 | +0.8% |
| late syntax error | 633 / 491 | 46.45 / 35.08 | -24.5% |
| long string | 730 / 700 | 53.37 / 48.03 | -10.0% |
| signed readings | 554 / 484 | 39.25 / 34.89 | -11.1% |
| scientific notation | 482 / 429 | 36.61 / 33.15 | -9.4% |
| spaced readings | 548 / 908 | 41.46 / 69.45 | +67.5% |
| nested readings | 531 / 869 | 40.03 / 66.42 | +65.9% |
| late escape | 762 / 979 | 56.21 / 67.17 | +19.5% |
| reading arrays | 2,131 / 1,828 | 93.09 / 67.90 | -27.1% |
| string IDs | 654 / 528 | 46.65 / 38.13 | -18.3% |
| events | 1,079 / 1,162 | 82.15 / 84.81 | +3.2% |
| events, 1 invalid | 1,113 / 1,154 | 85.06 / 84.45 | -0.7% |
| events, 4 invalid | 1,153 / 1,103 | 90.08 / 83.67 | -7.1% |
| events, 8 invalid | 1,191 / 1,125 | 94.67 / 83.63 | -11.7% |
| events, 16 invalid | 1,317 / 1,129 | 104.71 / 83.82 | -20.0% |
| events, 32 invalid | 1,543 / 1,145 | 122.46 / 84.47 | -31.0% |

### Process memory

Each process ran all 17 inputs in table order. These are whole-process values in MiB.

| Worker | Median peak RSS | Peak RSS range | Median private memory at end |
| --- | ---: | ---: | ---: |
| Hono | 228.74 | 225.64–231.90 | 225.59 |
| Plain JS | 230.01 | 227.44–232.64 | 226.00 |
| Akashi | 143.82 | 143.24–144.61 | 139.94 |
| Scanner | 144.60 | 142.82–145.59 | 140.46 |

RSS includes workerd, V8, code, buffers, and the JS heap. Private memory sums private clean and dirty pages from Linux smaps_rollup. Both metrics depend on workload order, runtime allocation, and garbage collection. They cannot tell us how much memory a specific request consumed or how much a deployed isolate would use.

## Validation without HTTP

Median microseconds per call starting with a UTF-8 byte array. JS time includes decoding and parsing. Wasm time includes the input copy, call, and reading the result. The final columns divide control time by scanner time. Values above one favor the scanner.

| Input | Bytes | JS µs | Akashi µs | Scanner µs | JS / scanner | Akashi / scanner |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| small object | 35 | 0.217 | 0.147 | 0.149 | 1.46× | 0.98× |
| numeric array | 4,097 | 6.350 | 62.521 | 1.039 | 6.11× | 60.15× |
| late syntax error | 4,098 | 11.513 | 62.406 | 1.045 | 11.02× | 59.74× |
| long string | 16,384 | 5.173 | 16.847 | 2.040 | 2.54× | 8.26× |
| signed readings | 4,143 | 3.927 | 31.678 | 1.055 | 3.72× | 30.02× |
| scientific notation | 4,033 | 6.905 | 23.715 | 1.400 | 4.93× | 16.94× |
| spaced readings | 4,910 | 4.220 | 33.910 | 34.124 | 0.12× | 0.99× |
| nested readings | 4,145 | 4.114 | 31.770 | 31.538 | 0.13× | 1.01× |
| late escape | 16,384 | 7.711 | 16.906 | 17.825 | 0.43× | 0.95× |
| reading arrays | 22,587 | 41.416 | 174.178 | 9.909 | 4.18× | 17.58× |
| string IDs | 3,072 | 14.984 | 6.201 | 6.874 | 2.18× | 0.90× |
| events | 9,704 | 38.394 | 36.259 | 38.260 | 1.00× | 0.95× |
| events, 1 invalid | 9,704 | 44.357 | 36.700 | 37.603 | 1.18× | 0.98× |
| events, 4 invalid | 9,704 | 46.525 | 36.693 | 38.559 | 1.21× | 0.95× |
| events, 8 invalid | 9,704 | 54.546 | 36.400 | 37.857 | 1.44× | 0.96× |
| events, 16 invalid | 9,704 | 69.291 | 36.558 | 37.714 | 1.84× | 0.97× |
| events, 32 invalid | 9,704 | 102.412 | 36.638 | 37.890 | 2.70× | 0.97× |

## Reproduce

Use the [SDK and Akashi setup](../../examples/json/README.md), Python 3, Go, and Linux procfs. The default command is `npm run bench:json`. For the recorded sample counts and CPU affinity, run the following from the repository root.

```sh
npm run build:json
bash tools/json.sh --reference
taskset -c 6 node bench/json/kernels.js
WORKERD_CPUS=4-7 ROUNDS=8 COUNT=3000 CLIENTS=12 taskset -c 8-15 python3 bench/run.py --json
```

### Controls and inputs

- **Hono** uses [two Hono 5.0.3 routes](hono.js). [Plain JS](plain.js) uses the same Fetch adapter as Wasm. Both [decode UTF-8 and call JSON.parse](validate.js). A well-formed UTF-8 batch gets one decode, followed by one parse per row.
- **Akashi** uses the original validator and the same SIMD line splitter as the scanner. The [reference build](../../tools/json.sh) forwards the document call to Akashi. **Scanner** adds fast paths for [flat number arrays and plain ASCII strings](../../examples/json/README.md#how-the-scanner-decides). Both builds use the same compiler, optimization flags, JS binding, and one-page memory profile. This isolates the scanner's effect with the current backend. The [earlier benchmark](baseline.md) used a different backend and workload mix.
- All four Workers use the same bounded body reader. Each returns a validity result or record counts. The JS controls construct parsed values and discard them. A consumer that needs decoded objects should include that work in a separate comparison. Akashi rejects unpaired surrogate escapes and nesting deeper than 64 containers. The [tests](../../test/json.test.js) check those differences.

The [fixtures](cases.js) include 2,048 one-digit numbers, the same array with a trailing comma, 768 varying signed integers, and 384 numbers in scientific notation. Spaced and nested readings exercise fallback using the same 768 integers. The two 16 KiB strings differ in whether the last bytes include an escape. A batch contains 256 lines, each holding an array of 16 readings, a quoted ID, or an event object. Every event batch has 9,704 bytes. Invalid events replace the final `}` with `]` at regular intervals.

### Measurements

The [Node.js driver](kernels.js) rotates JS, Akashi, and the scanner. It discards three warm-up batches, then records 12 samples per implementation. Each sample averages 20,000 calls for the small object or 256 for the other inputs. The [raw kernel samples](../results/scan-kernels.json) follow that same implementation order.

The [HTTP driver](../run.py) starts a fresh workerd process for each implementation in each of eight rounds. Each runs in each launch position twice. For each input, 12 concurrent clients send 2,000 warm-up requests followed by 3,000 measured requests over loopback. The [Go client](../load.go) checks every HTTP status and full response body, including the expected 400 response for the late syntax error.

The run used an AMD Ryzen AI Max+ 395, Linux 7.3.8, Node.js 26.13.1, workerd 2026-12-16, Go 1.27.3, Rattle `5584ef617`, Akashi sources matching `74d79b0`, and Binaryen 125. The scanner module was 12,710 bytes and the control was 10,392 bytes. CPU affinity limits scheduling, but the host was shared. Treat small differences and inconsistent wins as inconclusive. These local results cover warm instances. They do not measure edge latency, billing, or cold starts.
