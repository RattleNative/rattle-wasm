# When to use the generated compact producer

For the latency report on this connection, **256 rows was the first tested batch size with a consistent end-to-end advantage** for compact over both JSONL paths. At 4,096 rows, compact won every paired rotation against all three alternatives. At 1 and 16 rows, keep JSONL for simplicity unless request bytes themselves matter. The experiment leaves the interval between 16 and 256 open.

The [SDK example](../../examples/groups/README.md#serve-three-input-formats) keeps the input choice explicit. A producer with typed objects can encode them directly. A producer that already has JSONL would need to account for decoding and conversion before making the same choice.

## Cloudflare Workers results

Each row summarizes 72 timed requests. Producer CPU is the median thread time to make a fresh body, including allocation. Worker CPU is the sample-interval-weighted mean from Analytics. Elapsed time includes encoding, upload, the Worker, and the full response. Bytes exclude headers.

| Records | Path | Bytes | Producer CPU µs | Worker samples | Worker CPU µs | Elapsed p50 ms | p95 ms |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Hono JS | 48 | 36.5 | 16 | 475.7 | 30.16 | 49.09 |
| 1 | Wasm JSONL | 48 | 36 | 13 | 597.1 | 29.78 | 47.27 |
| 1 | Wasm gzip | 68 | 177.5 | 21 | 558.2 | 30.13 | 44.89 |
| 1 | Wasm compact | 4 | 36.5 | 13 | 449.7 | 30.27 | 44.73 |
| 16 | Hono JS | 761 | 46 | 24 | 537.0 | 31.07 | 46.32 |
| 16 | Wasm JSONL | 761 | 42.5 | 17 | 449.5 | 30.70 | 46.34 |
| 16 | Wasm gzip | 180 | 172 | 16 | 698.7 | 31.17 | 52.36 |
| 16 | Wasm compact | 68 | 33.5 | 22 | 426.5 | 29.68 | 55.33 |
| 256 | Hono JS | 12170 | 162.5 | 21 | 680.4 | 34.89 | 63.43 |
| 256 | Wasm JSONL | 12170 | 166 | 15 | 543.1 | 33.46 | 87.06 |
| 256 | Wasm gzip | 1452 | 335.5 | 21 | 628.7 | 34.29 | 278.30 |
| 256 | Wasm compact | 1056 | 47.5 | 16 | 436.6 | 30.36 | 46.90 |
| 4096 | Hono JS | 194871 | 1692.5 | 62 | 3802.0 | 171.98 | 360.36 |
| 4096 | Wasm JSONL | 194871 | 1612.5 | 32 | 888.6 | 169.14 | 497.80 |
| 4096 | Wasm gzip | 21295 | 2286.5 | 32 | 1714.0 | 101.37 | 413.49 |
| 4096 | Wasm compact | 16920 | 231.5 | 17 | 627.6 | 35.92 | 85.96 |

At 4,096 rows the Hono JS control used **6.06×** the mean Worker CPU of compact and **4.28×** the CPU of Wasm on identical JSONL. The JS-to-compact ratio ranged from 5.47× to 6.73× across runs. Changing the format cut the JSONL body by 91.3%. Median client write time fell from 75.54 ms for Hono JS to 0.15 ms for compact. Gzip also kept writes short but had the highest producer CPU. The [earlier 16,384-row study](formats.md) exceeded 10× for Worker CPU using a dedicated codec. The smaller generated SDK batches here did not reach that ratio.

## Paired latency

Each cell gives compact elapsed time minus the control in milliseconds and the number of compact wins out of 12 rotations. Negative values favor compact. For each simultaneous burst, subtract the control median from the compact median. Average those differences across the four bursts that rotate every socket through every format, then take the median of the 12 averages. This statistic can differ from the difference between two pooled medians.

| Records | vs. Hono JS | vs. Wasm JSONL | vs. Wasm gzip |
| ---: | ---: | ---: | ---: |
| 1 | −0.67 (8/12) | +0.54 (3/12) | +0.13 (6/12) |
| 16 | −0.78 (7/12) | +0.28 (6/12) | −1.91 (9/12) |
| 256 | −3.96 (10/12) | −7.94 (11/12) | −13.17 (9/12) |
| 4,096 | −157.41 (12/12) | −147.87 (12/12) | −118.75 (12/12) |

At 256 rows the median paired advantage over Wasm JSONL was 2.85 ms with four clients and 13.43 ms with eight. Against gzip, compact won only three of six four-client rotations at that size. Tail latency varied widely. Treat these measurements as a starting point for a workload-specific decision. No automatic switch is enabled.

## Method and limits

- On December 27, 2026 (US Central), one temporary gated [Worker](sizes.js) at DFW served the Hono JS cumulative control and the three [SDK paths](../../examples/groups/transport.js). All computed the same 16 cumulative groups. The 51,712-byte module included both example schemas. Cloud measurements exercised only the latency route.
- [Inputs](size-inputs.js) were prefixes of one seeded normal distribution in declaration order. Each [Node.js 24.18.0 producer thread](../staging/size-lane.mjs) used JSON serialization, level 1 gzip after serialization, or the generated allocating encoder. Tiny encoding times include timer overhead. The benchmark excludes object creation.
- Four randomized runs used 4, 8, 8, and 4 simultaneous connections. Every timed request reused its socket. All 96 warm-ups and 1,152 timed responses matched the reference and joined to successful invocation logs. An earlier attempt stopped on a gzip warm-up HTTP 404 before timing. The entire series restarted after a route check. The cause of that 404 is unknown.
- The Analytics query returned 404 observations. One belonged to the route check 175 ms before the first run, confirmed by the unmatched invocation without a sample parameter. Excluding it left 403 observations, including 45 warm-ups. Response padding to 1,025–1,056 bytes identifies each case. Analytics has no request ID for pairing CPU to client latency. Three run-specific cells had no CPU observation and appear as `n/a`. All pooled cells have observations.
- The 358 timed observations reported 64 KiB of Wasm memory each and shared isolate memory of 2.85 MiB at p50 and 4.26 MiB at p95. All paths shared the isolate. The [separate deployment study](large.md) measures per-format memory for 4,096 through 32,768 rows. Smaller request bodies alone do not establish lower peak memory.

## Reproduce

Run `node bench/groups/format-report.js --sizes` to verify the checked-in [first](../results/group-sizes-a4.json), [second](../results/group-sizes-b8.json), [third](../results/group-sizes-c8.json), and [fourth](../results/group-sizes-d4.json) runs and [Analytics samples](../results/group-sizes-metrics.json). See the [staging instructions](../staging/README.md#measure-small-batches-with-the-generated-sdk) for a fresh trial.
