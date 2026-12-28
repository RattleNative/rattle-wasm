# Edge analytics on one Cloudflare origin

**Use SIMD for large JSONL analytics even if producers vary the field order.** On 16,384 records, Hono JS used 4.63× the sampled mean Worker CPU of fused SIMD in declared order and 3.60× with all six key orders in rotation. The scalar Wasm path used more CPU than JS on rotating input. SIMD with JS output captured most of the gain. Fusing output saved a further 2.3% and 1.6% respectively.

**The 5× CPU target remains open.** At the observed JS means, fused execution would need to fall from 1,603 to 1,483 µs in declared order and from 2,106 to 1,515 µs with rotating keys. In the four runs, the JS to fused ratio ranged from 4.37× to 4.89× for declared order and 3.28× to 3.85× for rotating keys. SIMD with JS output reached 5.17× in one declared-order run. No aggregate reached 5×.

**Client latency stayed dominated by transport.** Reusing the same connections removed the assignment of an origin to each implementation in the [earlier trial](fast.md). Median client write time still ranged from 296 to 389 ms across the analytics cells. Fused won five of twelve paired rotations on declared order and seven on rotating order. Neither result supports a consistent end-to-end win. For the gateway and webhook, small CPU differences changed direction between runs. Keep the simple JS path for these operations when speed is the only selection criterion.

## Cloudflare Workers

All four implementations share [Hono routing](../../examples/edge/routes.js). [JS](control.js) decodes each window and calls `JSON.parse` per row. Scalar uses the original checked Wasm parser. SIMD uses the [vector parser](../../examples/edge/fast/analytics.rt) for analytics. Both merge window totals and serialize in JS. Fused uses the vector parser with [Wasm accumulation and JSON output](../../examples/edge/fast/execute.rt). The gateway and webhook use the original row decoders in every Wasm arm.

Each cell has 72 timed requests. Worker CPU is the sample-interval-weighted mean in microseconds. Time is the client p50 and p95 in milliseconds, including serialization, upload, and response. The gateway sends 40 bytes and the webhook sends 2,758 bytes. Both analytics inputs contain the same values, line lengths, and LF positions in 618,864 bytes. Only the order of keys changes.

| Operation | Implementation | Samples | Worker µs | Client p50 / p95 ms |
| --- | --- | ---: | ---: | ---: |
| Gateway | Hono JS | 26 | 553.7 | 31.61 / 52.22 |
| Gateway | Scalar | 31 | 483.1 | 32.31 / 54.67 |
| Gateway | SIMD | 35 | 560.3 | 30.73 / 56.62 |
| Gateway | Fused | 29 | 542.7 | 31.42 / 52.60 |
| Webhook | Hono JS | 21 | 526.0 | 32.44 / 51.67 |
| Webhook | Scalar | 30 | 486.7 | 32.50 / 50.11 |
| Webhook | SIMD | 25 | 561.7 | 32.29 / 46.18 |
| Webhook | Fused | 28 | 495.2 | 32.25 / 53.16 |
| Declared | Hono JS | 64 | 7,416.6 | 382.71 / 684.93 |
| Declared | Scalar | 66 | 3,826.8 | 447.06 / 655.98 |
| Declared | SIMD | 50 | 1,640.3 | 428.75 / 789.75 |
| Declared | Fused | 53 | 1,602.7 | 406.64 / 632.52 |
| Rotating | Hono JS | 60 | 7,573.7 | 448.14 / 806.24 |
| Rotating | Scalar | 60 | 8,818.4 | 444.12 / 778.91 |
| Rotating | SIMD | 52 | 2,139.2 | 502.73 / 812.46 |
| Rotating | Fused | 61 | 2,105.8 | 477.13 / 817.40 |

The [staging Worker](shared.js) used revision `d637ec1` and a single 53,708-byte module. Each Wasm arm had its own 64 KiB page. All 759 Analytics samples reported 192 KiB of Wasm memory. Across 691 timed samples, isolate memory measured 4.24 MiB at p50 and 6.53 MiB at p95. The shared isolate includes all implementations and retained allocations. This design cannot attribute memory to an individual arm. See the [separate deployments](fast.md#cloudflare-workers) for earlier per-Worker observations.

The Node.js 24.18.0 client ran four series with 4, 8, 8, and 4 producer threads. Each thread encoded fresh inputs on one keep-alive connection. Each randomized four-burst rotation assigned each implementation to each lane once per operation. All 1,248 requests joined to successful invocation logs at DFW. The 1,152 timed requests all reused connections and none reported a first request. The client checked the full response with distinct trailing padding for each cell. This separated warm-ups and timed samples in Analytics. The CPU observations are sampled and cannot be paired to individual client requests.

The paired latency statistic takes the difference between the median times of two implementations in each burst, averages those differences over a complete rotation, and reports the median across rotations. Negative values favor fused execution. Independent p50 values in the table above can give a different ordering.

| Operation | Fused minus JS, 4 clients | 8 clients | Combined | Fused wins |
| --- | ---: | ---: | ---: | ---: |
| Gateway | +1.57 ms | −1.22 ms | −1.17 ms | 7/12 |
| Webhook | −1.84 ms | −1.33 ms | −1.84 ms | 8/12 |
| Declared | −8.47 ms | +5.32 ms | +1.05 ms | 5/12 |
| Rotating | −12.48 ms | +8.34 ms | −3.67 ms | 7/12 |

## Local parser replay

The [replay](kernel.js) compares all 132 result words on every input window before timing the reducers. Each input has 20 windows. The copy control measures copying the bytes and setting the length. Both reducers include that work. Timings are median thread CPU in microseconds across nine rounds on Node.js 26.13.1, pinned to logical CPU 5. The harness rotates the three paths and discards three warm-up rounds.

| Key order | Copy | Scalar | SIMD | Scalar / SIMD |
| --- | ---: | ---: | ---: | ---: |
| Declared | 6.09 | 1,642.22 | 497.48 | 3.30× |
| Reversed | 6.52 | 5,090.32 | 853.08 | 5.97× |
| Rotating | 6.71 | 4,714.93 | 806.77 | 5.84× |

The [earlier replay](fast.md#parser-replay) took 5,680 µs on reversed keys. The new reducer recognizes all six permutations before falling back to the original decoder. The declared order still has a dedicated prefix check. These results exclude HTTP, stream scheduling, and response serialization.

## Larger windows in workerd

The [fused adapter](../../examples/edge/fast/binding.js) can combine four 32,192-byte windows into a single call. On both inputs this reduces the measured number of calls from 20 to 5. It grows the instance from one to three Wasm pages at initialization. Both configurations allow the same maximum read size in workerd. The larger window checks for overlong lines before handing the batch to Wasm.

The [Linux replay](../edge_windows.py) used 64 fresh workerd processes, alternating the order within eight pairs per case. Each process handled 48 warm-up requests and 96 timed requests. The server ran on CPU 4 and the client on CPU 7. Each column shows median main-thread CPU per request in µs and median process peak RSS in MiB. The change column takes the median of the eight within-pair percentage changes in CPU. Comparing the two independent column medians can give a different result.

| Order | Clients | One window µs / MiB | Four windows µs / MiB | Paired change | Four-window wins |
| --- | ---: | ---: | ---: | ---: | ---: |
| Declared | 1 | 1,355.9 / 81.24 | 1,462.1 / 81.67 | +1.0% | 4/8 |
| Declared | 8 | 1,194.1 / 96.77 | 1,020.4 / 96.71 | −5.0% | 8/8 |
| Rotating | 1 | 2,102.1 / 81.75 | 2,027.7 / 81.42 | −4.5% | 8/8 |
| Rotating | 8 | 1,795.4 / 97.06 | 1,761.7 / 96.35 | −0.9% | 5/8 |

Keep the single-page default. The CPU savings varied with concurrency, and the extra 128 KiB of linear memory stays allocated even when the Worker receives only small requests. Process RSS includes the runtime and varies by more than this allocation. The four-window option was tested locally only.

## Reproduce

Run `node bench/groups/format-report.js --edge-shared` to validate the four runs ([A](../results/group-edge-shared-a4.json), [B](../results/group-edge-shared-b8.json), [C](../results/group-edge-shared-c8.json), [D](../results/group-edge-shared-d4.json)) and [Analytics](../results/group-edge-shared-metrics.json). Run `node bench/edge/local-report.js` to summarize the [kernel](../results/group-edge-shared-kernel.json) and [window](../results/group-edge-windows.json) measurements. For new runs, see the [staging guide](../staging/README.md#rotate-four-edge-implementations-on-one-origin).
