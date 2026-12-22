# Hybrid latency reports on Cloudflare Workers

For the five 1 MiB JSON Lines uploads, the hybrid Worker averaged **2.71 ms of CPU per request**. That was 62.4% below Hono and 54.4% below Akashi. Mixed arrays accounted for the largest improvement over Akashi. Akashi still used slightly less CPU for exponents. Client latency moved in opposite directions at four and eight concurrent uploads.

Use the [opt-in hybrid scanner](../../examples/reports/README.md#optional-hybrid-scanner) for large reports with ignored mixed arrays. Keep the original scanner as the default until more representative traces confirm the tradeoff for small requests and numeric arrays.

## CPU per upload

Mean milliseconds from Workers invocation logs, excluding initial and warm-up requests. Each cell pools 24 requests at four clients and 48 at eight. Each Worker handled 360 timed 1 MiB uploads, with equal counts across the five inputs.

| 1 MiB input | Hono | Akashi | Hybrid | Hybrid CPU reduction vs. Hono |
| --- | ---: | ---: | ---: | ---: |
| Flat | 7.667 | 2.306 | 1.972 | 74.3% |
| Nested | 11.069 | 3.903 | 3.569 | 67.8% |
| Mixed arrays | 7.667 | 13.750 | 3.139 | 59.1% |
| Exponents | 5.903 | 2.500 | 2.583 | 56.2% |
| Literals | 3.722 | 7.236 | 2.278 | 38.8% |
| All five | 7.206 | 5.939 | 2.708 | 62.4% |

Hybrid used less mean CPU than Hono on each large input at both concurrency levels. The largest pooled speedup over Akashi was 4.38× for mixed arrays. For exponents, Hybrid used 3.3% more CPU than Akashi overall. The direction changed with concurrency. A separate 16 KiB flat control had a median of zero CPU milliseconds for every Worker in both runs. The whole-millisecond logs provide little resolution for that control.

## Latency and wall time

The client measured from the start of Fetch through the last response byte. Each row combines the five large inputs. Worker wall time comes from the same invocations. All times are in milliseconds.

| Clients | Worker | Mean Worker wall time | Client p50 | Client p95 |
| ---: | --- | ---: | ---: | ---: |
| 4 | Hono | 14.192 | 353 | 576 |
| 4 | Akashi | 14.475 | 337 | 614 |
| 4 | Hybrid | 9.492 | 448 | 628 |
| 8 | Hono | 17.592 | 579 | 847 |
| 8 | Akashi | 13.404 | 656 | 878 |
| 8 | Hybrid | 9.050 | 430 | 823 |

Hybrid saved about 5 to 9 ms of Worker wall time compared with Hono. The client spent hundreds of milliseconds per upload. This single-client-host experiment cannot establish a consistent end-to-end speedup.

## Memory and startup

[Workers Analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/) provided 1,178 adaptive samples across all inputs and phases. Memory percentiles use nearest ranks weighted by `sampleInterval`. Each measurement covers the shared isolate at invocation end. Concurrent requests can share an isolate, and the samples do not measure peak allocation per request.

| Worker | Samples | Isolate memory p50 / p95, MiB | Linear memory | Observed starts | Startup CPU p50, ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hono | 381 | 4.091 / 7.057 | 0 | 8 | 6.054 |
| Akashi | 391 | 2.479 / 3.663 | 64 KiB | 8 | 6.477 |
| Hybrid | 406 | 2.387 / 3.383 | 64 KiB | 9 | 5.495 |

Hybrid reduced observed p95 isolate memory by 52.1% relative to Hono. Startup figures use the unweighted nearest-rank median of nonzero `startupCpuTimeUs` samples. We saw too few starts to rank cold-start performance. Separately, the deployment CLI reported startup times of 2, 2, and 1 ms and gzip sizes of 13.37, 11.18, and 11.99 KiB for Hono, Akashi, and Hybrid, respectively.

## Cost implications

At the [Workers Standard CPU overage rate](https://developers.cloudflare.com/workers/platform/pricing/) of $0.02 per million CPU milliseconds, one million uploads with the same mix would save about **$0.09 against Hono** or **$0.065 against Akashi** if all CPU usage were above the included allowance. Multiply the difference in mean CPU milliseconds by $0.02 for that volume. CPU savings have no incremental dollar value while usage remains within the allowance. Request counts are identical. This estimate excludes base fees, logs, and other services. We did not measure the account bill.

## Method and reproduction

On December 21, 2026 (US Central time), one macOS host running Node.js 24.18.0 sent 1,338 requests through DFW to three temporary, key-protected Workers. The same deployments handled both runs. All status codes and response bodies matched, and every request joined to a successful invocation by Worker and Ray ID. We removed all three deployments afterward.

The [Hono 5.0.3 control](../events/hono-stats.js) uses JSON.parse. Both Wasm Workers use the [same single-report adapter](../../examples/rason/http.js). All three use the same streaming reader and return identical reports from POST `/http/latency`. The large [inputs](stats.js) matched the [local comparison](../hybrid.md) byte for byte. The two Wasm binaries matched the published [hashes](../results/hybrid.sha256). This measures one schema on synthetic input. The six-report example and a standalone Rason Worker were outside this deployment.

Each run included one initial request and six warm-ups per Worker. For each input the client ran six bursts per Worker, using every possible variant order once. The [four-client](../results/hybrid-stage-four.json) and [eight-client](../results/hybrid-stage-eight.json) files contain 1,296 timed requests and 42 initial or warm-up requests. The [Analytics samples](../results/hybrid-stage-metrics.json) have no request identifiers. The three array fixtures have identical response lengths, so only the invocation logs distinguish their CPU measurements.

Run the following command from the repository root to check the saved results. The last six lines show pooled CPU in Hono, Akashi, Hybrid order. For a fresh deployment, follow the [three-way staging procedure](README.md#three-way-latency-comparison).

```sh
node bench/staging/report.js --hybrid bench/results/hybrid-stage-{four,eight,metrics}.json
```
