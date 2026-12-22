# Batching Worker reads into fixed Wasm windows

Four windows per read reduced median main-thread CPU by **7.1–28.8%** across five 1 MiB uploads in local workerd. The text counter benefited most. Both Hono implementations used the same reader settings. At four windows, JavaScript used **4.15×** the CPU of Wasm for text, **2.15–2.81×** for JSON, and **1.02×** for RGBA. No measured HTTP workload reached 10× against JavaScript.

Keep the single-window default for small requests, tight memory budgets, or early rejection of oversized JSON lines. Try two windows for large JSON uploads and four for a mix of large requests. Four improved on one in 34 of 40 paired large-upload rounds. The 16 KiB flat JSON median increased by 11.3%. It fits in one read at every setting, so there are no asynchronous reads to save.

## Complete HTTP requests

Median main-thread CPU in microseconds per request. The numbers in the headers are kernel windows per read. The ratio compares the two four-window medians. All variants use Hono routing. Each Wasm variant uses the same [fused Worker](../examples/fused/README.md) and a single 64 KiB page. The JavaScript variants run the [corresponding JS functions](handoff.js) without a Wasm module.

| Input | Wasm 1 | Wasm 2 | Wasm 4 | Wasm 8 | JS 1 | JS 2 | JS 4 | JS 8 | JS 4 / Wasm 4 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Flat JSON 16 KiB | 66.4 | 61.6 | 74.0 | 74.6 | 97.5 | 98.3 | 98.0 | 92.3 | 1.33× |
| Words 16 KiB | 49.6 | 48.3 | 48.5 | 48.1 | 125.4 | 123.6 | 125.7 | 98.7 | 2.59× |
| RGBA 16 KiB | 53.0 | 52.9 | 53.2 | 52.9 | 64.4 | 63.5 | 63.6 | 63.7 | 1.20× |
| Flat JSON 1 MiB | 961.4 | 823.9 | 856.9 | 845.3 | 2,513.5 | 2,402.3 | 2,404.3 | 2,538.4 | 2.81× |
| Mixed arrays 1 MiB | 1,426.4 | 1,261.5 | 1,258.8 | 1,261.8 | 2,881.0 | 2,733.9 | 2,854.7 | 2,788.6 | 2.27× |
| Exponents 1 MiB | 961.7 | 895.4 | 893.9 | 841.5 | 1,980.6 | 1,949.2 | 1,925.9 | 1,873.0 | 2.15× |
| Words 1 MiB | 748.8 | 751.0 | 533.0 | 475.9 | 2,452.1 | 2,661.1 | 2,210.4 | 2,850.4 | 4.15× |
| RGBA 1 MiB | 916.2 | 879.0 | 825.1 | 805.8 | 977.9 | 927.0 | 844.3 | 866.8 | 1.02× |

## Where the time goes

The [reader](../worker/windows.js) requests a larger request-local buffer through [Workers readAtLeast](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreambyobreader/). It passes bounded views to the same synchronous kernels. After all complete windows have been processed, it moves any partial record to the front once. A short final read can still contain several complete windows.

For 1 MiB of 64-byte JSON rows, the [transfer test](../test/fused.test.js) counts 33, 17, 9, and 5 reads. In every case the binding makes 32 prefix calls of 32,457 bytes and one final call of 10,240 bytes. Each prefix includes nine bytes of the next row. The binding copies 1,048,864 bytes in total.

A separate eight-round experiment uses the same flat JSON input. All framing controls find the last LF and infer the record count from the fixed row width. The copy control first writes to Wasm memory. The empty control also calls the real binding with a zero-length slice and reads its result. The complete Worker performs normal validation and aggregation.

| HTTP control | One window, µs | Four windows, µs |
| --- | ---: | ---: |
| Read and frame | 612.7 | 498.5 |
| Copy and frame | 625.9 | 446.9 |
| Copy, empty call, and frame | 543.0 | 439.3 |
| Full report | 1,055.9 | 828.4 |

Some more expensive controls finished faster. Process variation exceeds the cost of individual calls, so subtracting these medians cannot isolate that cost. The [synchronous replay](handoff-calls.js) times the same 33 slices independently in Node.js. Copying them took **10.59 µs**, 33 empty binding calls took **1.21 µs**, and the full binding with parsing took **402.84 µs** per upload. The copy control checks the first and last bytes of each write. The empty control includes descriptor preparation and result handling. These timings exclude HTTP and asynchronous reads.

## Memory and latency

| Windows per read | JSON buffer, bytes | Words or RGBA buffer, bytes | Range of median peak workerd RSS across large Wasm inputs, MiB |
| ---: | ---: | ---: | ---: |
| 1 | 32,457 | 32,728 | 82.28–85.59 |
| 2 | 64,914 | 65,456 | 81.66–84.95 |
| 4 | 129,828 | 130,912 | 82.99–87.07 |
| 8 | 259,656 | 261,824 | 91.89–93.36 |

The buffers belong to individual requests. Four windows add about 96 KiB per large concurrent upload. A short declared length can reduce the allocation. Peak RSS includes the full process and warm-up. It cannot establish per-isolate memory on Cloudflare. Larger reads also delay the first opportunity to reject a long record on a slow stream. Local loopback requests do not measure that delay.

## Reproduce

Use the [fused build prerequisites](../examples/fused/README.md) with Rattle `5584ef6` and Akashi `5b0e011`.

```sh
npm run sdk
npm run test:fused
taskset -c 1 npm run bench:handoff:calls
WORKERD_CPUS=9 taskset -c 14 npm run bench:handoff
```

The [HTTP driver](handoff.py) rotates eight variants through eight rounds, with one fresh workerd process per variant per round. Each process handles 48 warm-ups followed by 512 small or 64 large timed requests. All 150,528 requests including warm-ups check status and exact response bytes. The [HTTP samples](results/handoff.json) include the Wasm hash, peak RSS, CPU, and wall time. The [synchronous samples](results/handoff-calls.json) cover 18 measured rounds after six warm-ups.

The shared host used an AMD Ryzen AI Max+ 395, Node.js 26.13.1, and workerd 2026-12-16. Scheduling and JIT variability affect these local measurements. The [earlier Cloudflare trial](staging/runtime.md) used single-window reads.
