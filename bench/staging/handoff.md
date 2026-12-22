# Read size on Cloudflare Workers

**Two windows per read used the least CPU for 1 MiB uploads.** In a December 22, 2026 trial through DFW, the [fused Worker](../../examples/fused/README.md) used 23.5% less mean CPU with two windows than with one. Four windows saved 15.0%. Each deployment used the same [Wasm binary](../results/handoff-stage.sha256) and a single 64 KiB page.

Keep the one-window default for small requests, tight memory budgets, or early rejection of oversized JSON records. For a CPU-bound service handling large uploads, try `fusedWorker(module, { windowsPerRead: 2 })`. Its extra request buffer costs about 32 KiB per large concurrent upload. Check client latency on the intended network before switching. The four-client p95 increased from 372 to 618 ms with two windows.

## CPU for large requests

Mean invocation CPU in milliseconds from Workers Logs. Each input has 72 timed requests per variant, 24 at four clients and 48 at eight. Each mix weights JSON Lines, words, and RGBA equally. Percentages use the unrounded observations.

| 1 MiB input | One | Two | Four | CPU saved with two vs. one |
| --- | ---: | ---: | ---: | ---: |
| JSON Lines | 2.028 | 1.569 | 1.833 | 22.6% |
| Words | 1.319 | 1.042 | 1.069 | 21.1% |
| RGBA | 1.847 | 1.361 | 1.514 | 26.3% |
| Equal mix | 1.731 | 1.324 | 1.472 | 23.5% |

Excluding the first authorized request seen by each module instance leaves means of 1.670, 1.312, and 1.449 ms. This marker alone cannot identify every cold start. CPU observations have whole-millisecond resolution. These results compare three buffer sizes with identical Hono routing and Wasm code. The [local experiment](../handoff.md) separately compares JavaScript and Wasm.

## Latency and concurrency

Each row pools the three large inputs for that client count. Client times cover Fetch through reading the last response byte. Percentiles use nearest ranks. Worker wall time and CPU are arithmetic means in milliseconds.

| Clients | Windows | CPU | Worker wall | Client p50 | Client p95 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 1 | 1.611 | 7.056 | 305 | 372 |
| 4 | 2 | 1.431 | 6.681 | 323 | 618 |
| 4 | 4 | 1.569 | 8.792 | 383 | 759 |
| 8 | 1 | 1.792 | 8.521 | 489 | 934 |
| 8 | 2 | 1.271 | 6.597 | 522 | 923 |
| 8 | 4 | 1.424 | 6.951 | 589 | 923 |

Two windows reduced mean CPU by 11.2% at four clients and 29.1% at eight. They also gave the lowest mean Worker wall time in each run. One window had the lowest median client latency in both runs. Upload time, client scheduling, and network variability contribute to these latencies. A single run per client count at one location cannot establish a repeatable p95 trend.

## Isolate memory

Weighted p50 / p95 in MiB from [915 adaptive Analytics samples](../results/handoff-stage-metrics.json). These cover all inputs, including initial and warm-up calls. The [report](report.js) assigns each sample to a unique client run by UTC timestamp and weights nearest ranks by `sampleInterval`. Isolate memory at invocation end includes other concurrent work and previous allocations. It does not measure peak memory per request.

| Windows | Samples at 4 / 8 clients | 4 clients | 8 clients | Both runs |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 104 / 220 | 2.606 / 3.855 | 2.294 / 3.575 | 2.388 / 3.698 |
| 2 | 90 / 204 | 2.698 / 4.133 | 2.387 / 4.209 | 2.432 / 4.195 |
| 4 | 106 / 191 | 2.819 / 4.490 | 3.266 / 6.265 | 3.003 / 5.891 |

The two-window p95 rose by 0.497 MiB overall. Four windows increased it by 2.193 MiB. Every sample reported 65,536 bytes of Wasm memory. The [reader](../../worker/windows.js) holds larger buffers in request-local JavaScript storage. For JSON the maximum buffer sizes were 32,457, 64,914, and 129,828 bytes. For words and RGBA they were 32,728, 65,456, and 130,912 bytes.

### Small requests

A 16 KiB upload fits in one read at every width. The table uses weighted mean Analytics CPU in microseconds, including startup when sampled. The invocation logs often reported zero at this scale.

| 16 KiB input | One | Two | Four |
| --- | ---: | ---: | ---: |
| JSON Lines | 629 | 725 | 763 |
| Words | 519 | 540 | 634 |
| RGBA | 537 | 490 | 538 |

## Method and reproduction

The [client](client.js) ran on macOS with Node.js 24.18.0. The six [fixtures](stats.js) covered two sizes on each route. Each input rotated through every order of the three variants once. The [four-client run](../results/handoff-stage-four.json) issued 453 requests and the [eight-client run](../results/handoff-stage-eight.json) issued 885. All 1,296 timed requests and 42 initial or warm-up requests matched the expected HTTP status and exact response bytes. Every request joined to a successful invocation log. Analytics used the distinct deployment versions and response sizes. Two consecutive queries returned the same sample counts.

All three deployments used gated workers.dev endpoints and 25.71 KiB compressed bundles. The three temporary Workers were removed and the original Worker list verified. For a fresh trial follow the [staging procedure](README.md#compare-read-sizes-on-one-wasm-page). To summarize the sanitized measurements, run the command below from the repository root. The names `single`, `double`, and `quad` correspond to one, two, and four windows.

```sh
node bench/staging/report.js --handoff bench/results/handoff-stage-{four,eight,metrics}.json
```
