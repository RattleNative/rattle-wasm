# Adaptive BYOB reads on Cloudflare Workers

The adaptive reader selected two windows for all 216 timed 1 MiB uploads and one for all 216 timed 16 KiB uploads. **The live trial exercised the size rule only.** Even with eight clients, no large request encountered two occupied slots on its own Worker instance. A [local workerd check](check.js) held uploads open on one isolate to verify the cap.

Use the [adaptive setting](../../examples/fused/README.md#adaptive-reads) when bounding the extra buffer space of overlapping large reads matters. Keep the one-window default for early rejection and the smallest per-request allocation. This trial gives no evidence that adaptive scheduling is faster than a fixed two-window setting.

## CPU and latency

The three Workers used Hono, identical [Wasm bytes](../results/handoff-stage.sha256), and one 64 KiB page. Each row pools equal numbers of 1 MiB JSON Lines, word-count, and RGBA requests. CPU and Worker wall time are arithmetic means in milliseconds from invocation logs. The client measured Fetch through the last response byte. Latency percentiles use nearest ranks.

| Clients | Setting | CPU | Worker wall | Client p50 | Client p95 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | Single | 1.764 | 8.375 | 550 | 710 |
| 4 | Double | 1.569 | 7.194 | 414 | 767 |
| 4 | Adaptive | 1.375 | 6.986 | 620 | 739 |
| 8, paced | Single | 1.944 | 8.563 | 648 | 1,033 |
| 8, paced | Double | 1.465 | 7.618 | 637 | 1,067 |
| 8, paced | Adaptive | 1.514 | 7.056 | 467 | 1,034 |

Adaptive used 22.0% less mean CPU than single at four clients and 22.1% less at eight. Double and adaptive both selected the same width for every large upload. Their CPU ranking changed between runs. Whole-millisecond log resolution, isolate placement, first requests, and network variation limit the precision of those differences. Compare settings within each run. The eight-client run used a different burst schedule.

### Mean invocation CPU by large input

Each cell is in milliseconds. Each setting contributed 24 timed requests per input at four clients and 48 at eight.

| Input | Clients | Single | Double | Adaptive |
| --- | ---: | ---: | ---: | ---: |
| JSON Lines | 4 | 2.125 | 1.833 | 1.417 |
| Words | 4 | 1.292 | 1.208 | 1.042 |
| RGBA | 4 | 1.875 | 1.667 | 1.667 |
| JSON Lines | 8, paced | 2.229 | 1.708 | 1.854 |
| Words | 8, paced | 1.583 | 1.083 | 1.125 |
| RGBA | 8, paced | 2.021 | 1.604 | 1.562 |

## Memory and overlapping uploads

Weighted p50 / p95 isolate memory in MiB from [944 Analytics samples](../results/adaptive-stage-metrics.json), including small requests, initial calls, and warm-ups. The report uses nearest ranks weighted by sample interval. These invocation-end samples include other allocations on the isolate. They cannot measure the peak buffer allocation of an individual request.

| Setting | Samples at 4 / 8 clients | 4 clients | 8 clients, paced |
| --- | ---: | ---: | ---: |
| Single | 106 / 209 | 2.419 / 4.511 | 1.762 / 2.481 |
| Double | 105 / 206 | 2.198 / 3.354 | 1.825 / 2.932 |
| Adaptive | 106 / 212 | 2.513 / 3.961 | 1.840 / 2.805 |

Adaptive had a higher p95 than double at four clients and a lower one at eight. The two-slot cap never engaged in these runs, so it cannot explain those differences. Every sample reported 65,536 bytes of Wasm linear memory.

In the separate loopback experiment, each client sent 4 KiB of a 1 MiB word-count upload, waited 150 ms, then completed the body. With 1, 2, 4, and 8 overlapping requests, respectively 1, 2, 2, and 2 used double windows. At eight, the other six used single windows. The extra live buffer capacity across the eight requests was 65,456 bytes, compared with 261,824 bytes if all eight had used two windows. The [tests](../../test/fused.test.js) also exercise overlap across different routes, cancellation, and reuse of a released slot.

## Method and exclusions

The completed runs took place on December 22, 2026 through DFW from one macOS client using Node.js 24.18.0. The [four-client run](../results/adaptive-stage-four.json) used the ordinary schedule. The [eight-client run](../results/adaptive-stage-eight.json) waited 500 ms before each timed large burst and used a 75-second request timeout. The pause was outside each request timer. All eight lanes still started together. Each run used all six variant orders per input.

Four earlier attempts were excluded in full. At four clients one attempt had a single 404 on a small fixed-single JSON request with no matching invocation log. Another ended with a client write error. Two unpaced eight-client attempts timed out. These failures limit the latency conclusions. The two completed runs included 453 and 885 requests. All matched the expected status and exact response bytes and joined to successful invocation logs. Analytics was queried separately for each completed interval, excluding intervening traffic. No retry samples were substituted within a run.

The [gated staging wrapper](adaptive.js) returned a width header for every successful request. Fixed variants reported the configured width and adaptive reported the actual decision. All bundles were 26.22 KiB compressed. The three temporary Workers and private staging files were removed and the original Worker list verified.

See the [staging procedure](README.md#compare-adaptive-and-fixed-reads) to run another trial. To summarize these sanitized samples, run the following command from the repository root.

```sh
node bench/staging/report.js --adaptive bench/results/adaptive-stage-{four,eight,metrics}.json
```
