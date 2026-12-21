# Root field selection and filtered event totals

These results cover the original bounded reader at `a250036`. The current `npm run bench:events` uses the same inputs with the new streaming reader for `/events`. See the [streaming study](stream.md) for large uploads and a comparison with the former reader.

The [event Worker](../../examples/events/README.md) beat Hono and plain JS in every round on 11 of the 13 inputs. The first-key case beat Hono in five of six rounds. Hono won all six rounds on the 24-byte object. These are synthetic workloads on local workerd.

- **Selecting a field.** Finding the first or last key in a 9,045-byte object took about 3.4 µs in Wasm and 8.4 µs in JS without HTTP. Both implementations validate the entire document. When returning an array of 2,048 readings, Wasm copied the selected bytes and JS serialized the parsed array. Wasm served 40.3% more requests per second than Hono, but p95 rose from 847 to 1,056 µs.
- **Filtering a batch.** With 128 of 256 records matching, Wasm handled 12,377 requests/s versus Hono's 10,525. Main-thread CPU dropped 15.6% and p95 fell from 1,121 to 1,024 µs. Malformed rows cost JS more because its parser throws. On nested readings, Wasm increased throughput by 24.8% but p95 rose from 1,349 to 2,076 µs. Test tail latency at the intended concurrency.
- **Memory.** Peak process RSS was 41.4% lower for Wasm than Hono across the suite. Each Wasm instance used a 64 KiB page. The two memory figures have different scopes. See [Workers runtime considerations](../../WORKERS.md).

## Local HTTP

Median requests per second over six rounds. The last column counts rounds where Wasm had higher throughput than Hono and plain JS respectively. The [HTTP samples](../results/events-http.json) include per-round latency and CPU data.

| Input | Hono | Plain JS | Wasm | vs. Hono | vs. JS | Wins out of 6 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| small object | 34,139 | 33,432 | 33,297 | -2.5% | -0.4% | 0 / 3 |
| first key | 19,096 | 17,648 | 19,950 | +4.5% | +13.0% | 5 / 6 |
| last key | 18,535 | 18,018 | 20,121 | +8.6% | +11.7% | 6 / 6 |
| missing key | 19,109 | 19,281 | 21,540 | +12.7% | +11.7% | 6 / 6 |
| invalid suffix | 17,147 | 16,929 | 21,928 | +27.9% | +29.5% | 6 / 6 |
| return array | 13,896 | 14,176 | 19,497 | +40.3% | +37.5% | 6 / 6 |
| escaped key | 22,082 | 21,541 | 26,819 | +21.5% | +24.5% | 6 / 6 |
| short rows | 9,315 | 9,479 | 11,076 | +18.9% | +16.8% | 6 / 6 |
| no matches | 10,571 | 10,661 | 12,496 | +18.2% | +17.2% | 6 / 6 |
| half match | 10,525 | 10,602 | 12,377 | +17.6% | +16.7% | 6 / 6 |
| all match | 10,550 | 10,807 | 12,246 | +16.1% | +13.3% | 6 / 6 |
| invalid rows | 7,453 | 7,427 | 12,396 | +66.3% | +66.9% | 6 / 6 |
| nested readings | 8,926 | 8,904 | 11,139 | +24.8% | +25.1% | 6 / 6 |

Each pair lists Hono first, followed by Wasm. Latency is the median of per-round p95 values. CPU time covers the workerd main thread only.

| Input | p95 µs | CPU µs/request | CPU vs. Hono |
| --- | ---: | ---: | ---: |
| small object | 418 / 422 | 26.83 / 27.53 | +2.6% |
| first key | 1,142 / 671 | 48.88 / 46.64 | -4.6% |
| last key | 1,108 / 745 | 50.58 / 46.41 | -8.2% |
| missing key | 680 / 602 | 49.10 / 43.07 | -12.3% |
| invalid suffix | 725 / 572 | 55.11 / 42.16 | -23.5% |
| return array | 847 / 1,056 | 68.51 / 47.64 | -30.5% |
| escaped key | 569 / 476 | 42.78 / 34.96 | -18.3% |
| short rows | 1,271 / 1,117 | 103.63 / 86.54 | -16.5% |
| no matches | 1,111 / 1,001 | 91.06 / 76.38 | -16.1% |
| half match | 1,121 / 1,024 | 91.40 / 77.17 | -15.6% |
| all match | 1,125 / 1,021 | 91.16 / 77.85 | -14.6% |
| invalid rows | 1,613 / 1,102 | 129.89 / 76.99 | -40.7% |
| nested readings | 1,349 / 2,076 | 108.19 / 85.43 | -21.0% |

## Process memory

Each process served all inputs in table order. All values are in MiB.

| Worker | Median peak RSS | Peak range | Median private memory at end |
| --- | ---: | ---: | ---: |
| Hono | 240.81 | 229.57–242.67 | 237.54 |
| Plain JS | 227.93 | 225.39–235.91 | 224.29 |
| Wasm | 141.09 | 140.80–142.00 | 137.54 |

RSS covers workerd, generated code, V8, buffers, and heap allocations. Private memory sums private clean and dirty pages from Linux smaps_rollup. Both measurements can vary with garbage collection and input order. Neither measures an individual request or isolate.

## Processing without HTTP

Median microseconds per call starting with UTF-8 bytes. Field calls produce a JSON string in JS and owned JSON bytes in Wasm. Batch calls produce a summary object. The [Node.js samples](../results/events-kernels.json) include decoding or copying, computation, and reading the result. Ratios above one favor Wasm.

| Input | Bytes | JS µs | Wasm µs | JS / Wasm |
| --- | ---: | ---: | ---: | ---: |
| small object | 24 | 0.252 | 0.148 | 1.70× |
| first key | 9,045 | 8.411 | 3.406 | 2.47× |
| last key | 9,045 | 8.420 | 3.405 | 2.47× |
| missing key | 9,055 | 8.409 | 3.389 | 2.48× |
| invalid suffix | 9,045 | 18.238 | 3.361 | 5.43× |
| return array | 9,032 | 18.967 | 4.189 | 4.53× |
| escaped key | 1,821 | 3.352 | 2.757 | 1.22× |
| short rows | 13,491 | 60.796 | 40.030 | 1.52× |
| no matches | 13,381 | 44.123 | 30.524 | 1.45× |
| half match | 13,253 | 44.885 | 31.539 | 1.42× |
| all match | 13,125 | 43.832 | 32.417 | 1.35× |
| invalid rows | 13,253 | 112.716 | 31.651 | 3.56× |
| nested readings | 27,179 | 48.746 | 22.397 | 2.18× |

## Reproduce

Use the [SDK and Akashi setup](../../examples/events/README.md), Python 3, Go, and Linux procfs. Run `npm run bench:events` for the default settings. The recorded sample counts and CPU affinity used these commands.

```sh
npm run build:events
taskset -c 6 node bench/events/kernels.js
WORKERD_CPUS=4-7 ROUNDS=6 COUNT=3000 CLIENTS=12 taskset -c 8-15 python3 bench/run.py --events
```

### What the controls cover

[Hono](hono.js) and [plain JS](plain.js) share a [JS implementation](js.js) that decodes the body, parses JSON, and either serializes the selected value or sums readings. It decodes each batch once and parses each row separately. Plain JS and Wasm share a Fetch adapter. All three use the same bounded request reader. The [tests](../../test/events.test.js) compare the exact status and response bytes on every timed input.

The [fixtures](cases.js) have valid UTF-8 and no duplicate keys. Selected values have the same spelling after `JSON.stringify`. All readings are canonical u32 tokens. Consequently the controls can return identical responses without implementing every Akashi rule. On arbitrary inputs, JS can lose integer precision, change raw formatting, collapse duplicate keys, and accept integer-valued decimal or exponent tokens. Akashi applies stricter depth and escape rules. The JS controls only handle valid UTF-8 batches. See the [Worker contract](../../examples/events/README.md#api-contract) before comparing other workloads.

The first and last key tests change the position of `id` relative to the same numeric array. The invalid suffix replaces the final brace after a valid field. Short rows use 512 records with only `ok` and `value`. The next four batches contain 256 tagged records. The invalid batch changes only the final character of every eighth row in the half-match batch. The last batch has 80 objects, each with an array of 64 readings and a nested source object.

### Sampling

The [Node.js driver](kernels.js) alternates execution order, discards two warm-up samples, and records twelve samples per implementation. Samples average 10,000 calls on the small object or 256 elsewhere. The [HTTP driver](../run.py) starts a fresh workerd process per implementation in each of six rounds. Launch order rotates so each runs in every position twice. The [Go client](../load.go) uses 12 concurrent clients over loopback, with 2,000 warm-up and 3,000 timed requests per input per round. It checks the status and entire body on every request.

The machine had an AMD Ryzen AI Max+ 395 running Linux 7.3.8. The run used Node.js 26.13.1, workerd 2026-12-16, Hono 5.0.3, Go 1.27.3, Rattle `5584ef617`, Akashi sources matching `74d79b0`, and Binaryen 125. The module was 22,465 bytes. CPU affinity limits scheduling, but the host was shared. The timings cover warm local instances. They cannot predict cold starts or deployed CPU time.
