# Direct Fetch and BYOB on Cloudflare Workers

Keep Hono for this workload. With 1 MiB RGBA uploads, the direct Fetch switch had a smaller compressed bundle and a lower overall CPU mean. Its CPU advantage disappeared among samples with zero recorded startup CPU. Changing the Hono reader showed a smaller gain that persisted in that subset. The existing example defaults remain unchanged.

## What changed

- **Hono** uses the existing four-window BYOB handler. It reads up to 130,912 bytes at a time and sends 32,728-byte windows to the SIMD kernel.
- **Direct** sends the same literal POST paths to the same handlers using a Fetch switch on the URL pathname. The bundle omits Hono.
- **Aligned** retains Hono and reads up to 131,076 bytes. Each read is processed immediately, including any complete pixels remaining after four full Wasm windows. The only carry between reads is an incomplete pixel.

The [implementation](../transport.js) serves the same three paths with one identical 33,936-byte module. The compressed gated deployments were 26.64 KiB for Hono, 14.88 KiB for direct Fetch, and 26.64 KiB for aligned reads. The [local probes](../transport.md) counted nine reads and 33 Wasm calls for the original 1 MiB path, versus eight reads and 40 calls for aligned reads. We left these probes out of the deployed bundles.

## Sampled CPU and isolate memory

The tables use [345 Workers Analytics samples](../results/transport-stage-metrics.json) across both input sizes, including initial requests and warm-ups. Successful response lengths distinguish the 16 KiB and 1 MiB inputs. Means and nearest-rank percentiles use sample interval weights. Counts are unweighted. CPU times are in microseconds.

| 1 MiB variant | Samples | Mean CPU | CPU p50 / p95 | Isolate memory p50 / p95, MiB |
| --- | ---: | ---: | ---: | ---: |
| Hono | 70 | 1,656.7 | 1,225 / 4,642 | 2.075 / 3.387 |
| Direct | 70 | 1,328.5 | 1,190 / 2,391 | 2.044 / 2.997 |
| Aligned | 72 | 1,380.9 | 1,125 / 4,020 | 2.029 / 3.170 |

Direct used 19.8% less mean CPU than Hono across these samples. However, 10 Hono samples, four direct samples, and six aligned samples reported nonzero startup CPU. Isolate placement and startup frequency can change this comparison. All three variants recorded 65,536 bytes of Wasm memory throughout. Isolate memory is sampled at invocation end and can include concurrent work. It does not identify per-request peak allocation.

### Sensitivity to startup

The following rows retain only samples with `startupCpuTimeUs === 0`. This filter removes a different set of requests for each deployment. It cannot isolate routing cost by itself.

| Variant | 1 MiB samples | 1 MiB mean CPU | 1 MiB CPU p50 / p95 | 16 KiB mean CPU |
| --- | ---: | ---: | ---: | ---: |
| Hono | 60 | 1,199.1 | 1,147 / 1,760 | 479.7 |
| Direct | 66 | 1,230.3 | 1,186 / 2,065 | 457.1 |
| Aligned | 66 | 1,129.0 | 1,079 / 1,553 | 493.9 |

At 1 MiB, direct used 2.6% more CPU and aligned used 5.8% less than Hono in this subset. At 16 KiB, the direction reversed for both alternatives. A smaller bundle may matter for a service with frequent starts. These measurements do not justify replacing Hono for general routing or changing the global read width.

## Complete timed requests

The [four-client](../results/transport-stage-four.json) and [eight-client](../results/transport-stage-eight.json) runs provided 24 and 48 timed requests per variant per size. The 1 MiB rows below exclude initial and warm-up phases. CPU and Worker wall means use whole-millisecond invocation logs matched by Ray ID. The first-request count comes from a separate marker set by the staging wrapper. Client latency includes the last response byte. All times here are in milliseconds.

| Clients | Variant | First requests | Mean CPU | Mean Worker wall | Client p50 / p95 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | Hono | 6 | 1.583 | 7.083 | 372 / 977 |
| 4 | Direct | 2 | 1.000 | 8.375 | 292 / 672 |
| 4 | Aligned | 4 | 1.125 | 6.458 | 478 / 620 |
| 8 | Hono | 4 | 0.958 | 7.021 | 700 / 1,056 |
| 8 | Direct | 2 | 0.750 | 7.625 | 478 / 1,032 |
| 8 | Aligned | 2 | 0.708 | 5.875 | 644 / 1,013 |

Direct had lower median client latency than Hono at both concurrency levels despite higher average Worker wall time. Network and upload variation make client latency a poor proxy for dispatch cost here.

## Scope and reproduction

All 450 requests on December 22, 2026 went through DFW from one macOS client running Node.js 24.18.0. Each size used six variant orders, one per round. A 500 ms pause preceded each timed large burst, outside its timer. Every status and response body matched. Every invocation log joined successfully after ingestion. Analytics stabilized at 345 samples. No request retries were substituted. All three temporary Workers and the private staging directory were removed, and the original Worker names and IDs were verified.

See the [trial procedure](README.md#compare-fetch-dispatch-and-rgba-readers). Recompute the summary from the sanitized samples with the following command.

```sh
node bench/staging/report.js --transport bench/results/transport-stage-{four,eight,metrics}.json
```
