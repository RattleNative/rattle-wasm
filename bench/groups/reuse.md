# Reusing a grouped upload buffer

On Cloudflare Workers, [keeping a single spare BYOB buffer](../../examples/groups/README.md#reuse-an-upload-buffer) reduced isolate memory p95 by **52.5–68.3% against Hono JS** across both concurrency orders. At eight clients the memory advantage held in both runs, with 94.5–96.9% of timed requests reusing the spare. Hono JS used **2.40–3.04×** as much mean CPU across the four runs.

Use this option for repeated large grouped uploads when reducing isolate memory is a priority. It remains off by default. In the reverse four-client run, CPU increased 16.8% compared with the same Wasm encoder without reuse. Client p95 was higher than JS in all four runs. A deliberately synchronized local workload also showed that high concurrency on a single instance can erase most of the reuse benefit.

See the [single-origin follow-up](phases.md) for client timing and the separate costs of the body reader, Wasm handoff, and matcher.

## Controls

The [grouped output trial](output.md) describes the four overlapping range counts, the 256 KiB input, and the exact JSON responses. This follow-up replaces the JS renderer control with a Worker that reuses an upload buffer. All versions run Hono and process each JSON Lines record in one pass.

| Variant | Implementation | Gzip including the staging gate |
| --- | --- | ---: |
| hono | JavaScript with JSON.parse | 14.18 KiB |
| combined | Wasm reduction, JS objects, BigInt sums, and string output | 25.91 KiB |
| output | Wasm reduction, typed totals, and Wasm JSON encoding | 26.97 KiB |
| reused | Output plus a cleared BYOB buffer shared between completed requests | 27.11 KiB |

The final two variants used identical 51,237-byte modules. The [reuse control](reused.js) also recorded one hit or miss per body in a WeakMap and returned a diagnostic header. That overhead is included in its timings. All three Wasm variants reported one 65,536-byte page in every Analytics sample.

## Cloudflare Workers

Two sets of fresh deployments used identical JS and Wasm bytes for each corresponding variant on December 22, 2026. The forward set ran four clients and then eight. The reverse set ran eight and then four. Each run interleaved 2, 4, 8, and 16 groups over four rounds and balanced variant positions. Both sets used DFW. All 1,616 requests in these sets matched the exact expected response and a corresponding invocation log. Of these, 1,536 were timed and 80 were initial or warm-up requests.

An earlier deployment returned three HTTP 404 responses among 276 requests. We discarded that entire attempt and deleted its Workers. The two complete trials allowed at least 65 seconds after deployment. The cause of the earlier failures is unknown.

Each CPU figure averages the four group counts equally. Within each count the reporter weights Analytics samples by their sample interval. The zero-start column excludes samples with positive startup CPU. The memory columns use weighted nearest ranks across all counts within a run. These samples include warm-ups, may include concurrent work, and can miss peaks. Counts and starts refer to observed samples. Client times and hits cover only timed requests. The client measures through the last response byte.

| Order | Clients | Variant | Samples | Starts | Mean CPU µs | Zero-start µs | Isolate p50 / p95 MiB | Client p50 / p95 ms | Hits / timed |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| forward | 4 | hono | 64 | 6 | 5892.7 | 5347.1 | 2.747 / 3.621 | 209.6 / 391.5 | — |
| forward | 4 | combined | 61 | 4 | 2297.5 | 2016.5 | 2.687 / 4.046 | 239.5 / 372.0 | — |
| forward | 4 | output | 61 | 5 | 2156.3 | 1834.3 | 2.694 / 3.560 | 205.9 / 383.6 | — |
| forward | 4 | reused | 60 | 4 | 1939.1 | 1664.0 | 1.713 / 1.722 | 233.5 / 411.8 | 61 / 64 |
| forward | 8 | hono | 120 | 4 | 3962.3 | 3811.4 | 3.373 / 6.241 | 229.3 / 412.3 | — |
| forward | 8 | combined | 102 | 5 | 1602.1 | 1501.9 | 2.934 / 6.020 | 356.1 / 437.7 | — |
| forward | 8 | output | 107 | 5 | 2047.9 | 1821.3 | 2.941 / 5.790 | 351.9 / 432.6 | — |
| forward | 8 | reused | 102 | 4 | 1649.5 | 1492.6 | 1.708 / 1.979 | 202.3 / 413.4 | 124 / 128 |
| reverse | 8 | hono | 115 | 5 | 4379.7 | 4165.3 | 3.496 / 5.867 | 198.2 / 387.1 | — |
| reverse | 8 | combined | 98 | 5 | 1772.2 | 1619.5 | 3.430 / 7.998 | 272.4 / 433.3 | — |
| reverse | 8 | output | 110 | 8 | 2086.9 | 1719.1 | 2.816 / 4.924 | 234.1 / 435.9 | — |
| reverse | 8 | reused | 99 | 7 | 1556.9 | 1354.0 | 1.715 / 2.115 | 279.5 / 405.3 | 121 / 128 |
| reverse | 4 | hono | 65 | 1 | 4068.2 | 4010.9 | 3.368 / 4.365 | 174.8 / 361.5 | — |
| reverse | 4 | combined | 62 | 2 | 1583.0 | 1451.5 | 2.810 / 6.392 | 324.9 / 375.4 | — |
| reverse | 4 | output | 51 | 2 | 1344.1 | 1247.4 | 3.930 / 6.531 | 180.0 / 365.6 | — |
| reverse | 4 | reused | 59 | 1 | 1570.1 | 1478.1 | 1.718 / 1.991 | 187.6 / 383.9 | 63 / 64 |

At eight clients the spare reduced memory p95 by 65.8% and 57.0% compared with the same Wasm encoder without reuse. At four clients the reductions were 51.6% and 69.5%. The encoder alone had mixed results relative to JS, including 6.531 vs. 4.365 MiB in the reverse four-client run. These observations favor retaining a cleared upload buffer for this workload. They do not establish the same savings for other upload sizes, locations, or request distributions.

The reused Worker recorded 369 hits in 384 timed requests. Each hit means that the slot contained a buffer when the request acquired it. Multiple clients can use different instances, and their uploads can arrive at different times. Neither the client count nor the hit rate measures the number of simultaneous reads inside an isolate.

The [forward four-client](../results/group-reuse-forward-four.json) and [eight-client](../results/group-reuse-forward-eight.json) logs correspond to [677 Analytics samples](../results/group-reuse-forward-metrics.json). The [reverse eight-client](../results/group-reuse-reverse-eight.json) and [four-client](../results/group-reuse-reverse-four.json) logs correspond to [659 Analytics samples](../results/group-reuse-reverse-metrics.json). Each sample matched a single run at the default zero clock tolerance.

## Forced overlap in workerd

The [local driver](../group_reuse.py) used 16 groups, 256 KiB per upload, and workerd 2026-12-16 on CPU 4 with the client on CPU 7. Every burst sent 4 KiB on each connection before sending the rest. With multiple clients, the driver waited 5 ms after sending all prefixes. This holds requests below the first BYOB threshold so several reads compete for the same slot. The delay rules out a meaningful client latency comparison.

Each of 12 rounds rotated the order and started a fresh process per variant and concurrency level. Each process handled 48 warm-ups and 96 measured requests. All 13,824 measured responses passed byte checks. Both columns show medians from the [raw process measurements](../results/group-reuse-http.json), in **hono / combined / output / reused** order. Peak RSS includes the entire process.

| Clients | Main-thread CPU µs per request | Peak RSS MiB | Hits / timed for reused |
| ---: | ---: | ---: | ---: |
| 1 | 941.64 / 456.78 / 420.36 / 432.68 | 81.26 / 84.24 / 88.82 / 79.04 | 1152 / 1152 |
| 4 | 919.83 / 456.56 / 466.64 / 459.23 | 92.83 / 85.04 / 89.71 / 87.97 | 288 / 1152 |
| 8 | 898.55 / 416.43 / 415.02 / 426.86 | 101.94 / 87.70 / 92.02 / 91.32 | 144 / 1152 |

Every measured burst recorded exactly one hit on average. At eight clients that gives a 12.5% hit rate and saves only 0.70 MiB of median peak RSS compared with output. With sequential requests the difference was 9.78 MiB. The policy caps idle storage at one 128,768-byte buffer per Worker instance. Eight simultaneous full-width reads still require eight buffers.

## Reproduce

Follow the [example setup](../../examples/groups/README.md#run-the-example). Use two available Linux CPUs for the local trial. The last two commands read the saved Cloudflare data offline.

```sh
npm run test:groups
ROUNDS=12 WORKERD_CPUS=4 taskset -c 7 npm run bench:groups:reuse
node bench/staging/report.js --group-reuse bench/results/group-reuse-forward-{four,eight,metrics}.json
node bench/staging/report.js --group-reuse bench/results/group-reuse-reverse-{eight,four,metrics}.json
```

See the [staging instructions](../staging/README.md#compare-grouped-buffer-reuse) for new deployments. The local benchmark writes `build/group-reuse-http.json`.
