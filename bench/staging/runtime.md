# Shared stream reader on Cloudflare Workers

On December 22, 2026 (US Central time), three gated Workers handled **1,338 verified requests** through DFW. All used Hono 5.0.3 for routing. Across the three 1 MiB inputs, Wasm with a bring-your-own-buffer (BYOB) reader used **68.6% less mean CPU than JavaScript with BYOB**. Switching the same Wasm modules from default reads to BYOB cut mean CPU by **66.5%**.

Use the shared reader for large uploads when the handler can process bounded blocks synchronously. The binary example shows why the reader matters. With default reads, Wasm consumed more CPU than JavaScript with BYOB. Changing the reader reversed that result.

## Invocation CPU

Mean CPU milliseconds from [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/). Each cell pools 24 timed invocations at four clients and 48 at eight. Each deployment handled 216 timed 1 MiB requests. The table uses the unrounded means to compute ratios.

| Input | JS BYOB | Wasm default | Wasm BYOB | JS BYOB / Wasm BYOB | Wasm default / Wasm BYOB |
| --- | ---: | ---: | ---: | ---: | ---: |
| JSON Lines | 7.028 | 6.431 | 2.458 | 2.86× | 2.62× |
| Variable-length words | 8.069 | 5.000 | 1.375 | 5.87× | 3.64× |
| Raw RGBA | 3.556 | 6.083 | 2.028 | 1.75× | 3.00× |
| Equal mix | 6.218 | 5.838 | 1.954 | 3.18× | 2.99× |

Excluding the first authorized request seen by each module instance left means of 6.010, 5.818, and 1.935 ms, respectively. This marker does not identify every cold start. The 16 KiB controls often measured zero at whole-millisecond resolution. See the sampled microsecond data below for those smaller requests.

The [synchronous Node.js benchmark](../scan.md) exceeded 10× on variable-length words. The corresponding deployed Worker reached 5.87× by mean invocation CPU. This test did not establish a 10× HTTP speedup.

## Client latency

Nearest-rank p50 / p95 in milliseconds, from the start of Fetch through reading the last response byte. Each row combines the three 1 MiB inputs. Worker wall time is the arithmetic mean in milliseconds.

| Concurrency | Implementation | Client p50 / p95 | Worker wall time |
| ---: | --- | ---: | ---: |
| 4 | JS BYOB | 606 / 1,072 | 16.46 |
| 4 | Wasm default | 597 / 746 | 17.56 |
| 4 | Wasm BYOB | 519 / 774 | 7.82 |
| 8 | JS BYOB | 460 / 837 | 13.58 |
| 8 | Wasm default | 422 / 790 | 14.57 |
| 8 | Wasm BYOB | 480 / 855 | 9.10 |

Wasm BYOB had the lowest Worker wall time at both concurrency levels. At eight clients its client p95 was the highest of the three. Upload time, network variation, and scheduling are part of the client measurements. One location and one run per concurrency level provide limited evidence about latency.

## Isolate memory and startup

[Workers Analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/) returned 934 adaptive samples. The tables use nearest-rank memory percentiles weighted by `sampleInterval`. Memory covers the entire isolate at invocation end. Other concurrent requests, allocations from earlier requests, and all loaded modules can contribute. These samples cannot determine per-request peak memory.

| Deployment | Samples | Memory p50 / p95, MiB | Wasm linear memory | Observed starts | Startup CPU p50, ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| JS BYOB | 331 | 3.374 / 4.685 | 0 | 14 | 5.669 |
| Wasm default | 311 | 5.676 / 11.661 | 192 KiB | 11 | 7.308 |
| Wasm BYOB | 292 | 2.746 / 4.058 | 192 KiB | 10 | 6.676 |

Wasm BYOB reduced overall p95 memory by 65.2% relative to Wasm default and 13.4% relative to JS BYOB. Its median memory on the 1 MiB word and RGBA requests was higher than JS BYOB. Startup CPU is the unweighted nearest-rank median of nonzero `startupCpuTimeUs` values. The sample count is small, and the JS control had the lowest observed median. Compressed bundles were 14.10 KiB for JS and 25.54 KiB for each Wasm deployment.

### Breakdown by input

All six responses have distinct byte lengths. The [report](report.js) uses response length and HTTP status to group successful Analytics samples. These include initial and warm-up requests. Each memory cell shows p50 / p95 in MiB.

| Input | JS BYOB | Wasm default | Wasm BYOB |
| --- | ---: | ---: | ---: |
| JSON Lines, 16 KiB | 2.360 / 3.516 | 3.427 / 4.626 | 1.857 / 2.123 |
| Words, 16 KiB | 3.780 / 4.497 | 5.622 / 8.344 | 2.809 / 3.402 |
| RGBA, 16 KiB | 3.968 / 4.716 | 6.004 / 11.875 | 2.996 / 3.652 |
| JSON Lines, 1 MiB | 3.405 / 4.060 | 5.461 / 9.106 | 2.496 / 2.777 |
| Words, 1 MiB | 2.344 / 4.873 | 7.102 / 12.743 | 3.059 / 4.371 |
| RGBA, 1 MiB | 2.406 / 5.030 | 7.775 / 12.325 | 3.247 / 4.839 |

Weighted mean CPU in microseconds for the small inputs, including startup when sampled, follows the same grouping.

| 16 KiB input | JS BYOB | Wasm default | Wasm BYOB |
| --- | ---: | ---: | ---: |
| JSON Lines | 799 | 942 | 759 |
| Words | 908 | 624 | 582 |
| RGBA | 826 | 746 | 632 |

## Method

The [JS control](runtime-hono.js) uses JSON.parse, a scalar word counter, and a pixel loop. Both [Wasm Workers](runtime-wasm.js) load the same [three binaries](../results/runtime-stage.sha256), verified byte for byte. Each module has a single fixed 64 KiB page. The [shared reader](../../worker/windows.js) fills request-owned storage. Default reads copy stream chunks into the window. BYOB uses [readAtLeast](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreambyobreader/) when available. All Wasm variants still copy each window into linear memory synchronously.

Each [fixture](stats.js) targets one POST route. The flat latency report at `/http/latency` uses the hybrid scanner. The text at `/words` repeats a deterministic 16 KiB block with varying word lengths. The binary upload at `/rgba` repeats red, green, blue, and white pixels with different alpha values. All routes return small JSON summaries. These synthetic cases do not measure arbitrary JSON parsing or large response bodies.

A single macOS client with Node.js 24.18.0 sent [453 requests at four clients](../results/runtime-stage-four.json) and [885 at eight](../results/runtime-stage-eight.json). For each input, the six rounds used every variant order once. All 1,296 timed requests and 42 initial or warm-up calls matched the expected status and response bytes. The collector joined all requests to successful invocation logs by Worker and Ray ID. The [Analytics file](../results/runtime-stage-metrics.json) contains the separate adaptive samples. All three deployments were removed after collection.

Run this from the repository root to reproduce the CPU, latency, and weighted memory summaries. The output names `hono`, `standard`, and `wasm` denote JS BYOB, Wasm default, and Wasm BYOB, in that order. See the [staging instructions](README.md#shared-runtime-comparison) for a fresh trial.

```sh
node bench/staging/report.js --runtime bench/results/runtime-stage-{four,eight,metrics}.json
```
