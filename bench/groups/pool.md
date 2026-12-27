# Adaptive group read buffers

This follow-up to the [single-buffer study](runtime.md) tests how much simultaneous demand justifies keeping more than one transferable upload buffer per isolate. All four Workers use Hono, the same [lookahead reducer](lookahead.rt), and identical compact input bytes.

## Policy

The [group reader](../../examples/groups/http.js) accepts a byte budget. Each slot can own one cleared 128,768-byte BYOB buffer. Slots are allocated on demand, never up front. The budget counts both idle and checked-out slots. It does not cap overall isolate memory or the temporary read storage of requests above the limit.

| Worker | Read policy | Maximum bytes in the pool |
| --- | --- | ---: |
| wasmbase | Length-sized reads with suffix movement | 0 |
| wasmpool | One reusable slot with a final view | 128,768 |
| pool4 | Adaptive, up to four slots | 515,072 |
| pool8 | Adaptive, up to eight slots | 1,030,144 |

A positive integer length hint of at least 64,384 bytes makes a request eligible. Content length only affects allocation. The reader checks framing against the actual bytes. When all slots are busy, a new request uses the length-sized fallback without waiting. The adapter returns the slot in a `finally` block, even after cancellation or a failed transfer. A successful read clears the entire buffer before saving it. A lost buffer leaves the slot available for a fresh allocation.

Every 16 arrivals, including ineligible requests, the pool releases idle slots above that interval's peak reservations. After a burst, sustained serial traffic reduces the pool to one slot within at most 31 more arrivals. An interval of exclusively small requests with no active reservations drops the idle pool entirely. There is no wall-clock timeout. An isolate with no further traffic can retain its last set of slots until disposal.

### Using the reader

Pass a single reader to the routes sharing the budget. This example uses the default JSONL framing. The [benchmark](runtime.js) supplies a compact binary reader that uses the same pool and allows a nonzero final byte offset. Existing routes keep their previous policy unless they opt in.

```js
import { adaptiveGroupReader, groupRoutes } from "./examples/groups/http.js";

const read = adaptiveGroupReader({ maxBytes: 512 * 1024 });
const app = groupRoutes(reports, undefined, read);
```

The reader rounds the budget down to whole slots. A budget below one slot fails at construction. The [tests](../../test/group-pool.test.js) exercise delayed completions, reverse release order, stale data clearing, shrinkage, regrowth, malformed records, failed transfers, and overflow beyond the cap.

## Local workerd with forced overlap

The [Linux driver](../group_runtime.py) sent 4,096 bytes on every connection and held back the rest for 5 ms on multi-client bursts. Each process served one policy, distribution, and concurrency level. We used the same staged modules as the live trial. The workerd main thread ran on logical CPU 4 and the client ran on CPU 7. Each process handled 48 warm-ups followed by 96 measured requests. The order rotated through four positions over eight rounds.

We retained the [first trial](../results/group-pool-local.json) and a [repeat](../results/group-pool-repeat.json) because host load varied during the first trial. Together they covered 512 fresh processes and 73,728 successful requests, including warm-ups. CPU uses main-thread scheduler time per request. Peak RSS covers the entire process including startup. Comparisons should use policies measured in the same trial and workload.

With 1, 2, 4, and 8 clients, the single slot served 100%, 50%, 25%, and 12.5% of timed reads from a saved buffer. Four slots served 100%, 100%, 100%, and 50%. Eight slots served 100% throughout. These counts held in every round of both trials. With eight clients, that means 96, 384, and 768 hits per 768 timed uploads for each distribution.

The following results cover eight clients. Each policy column shows median main-thread CPU in µs per request and median peak process RSS in MiB. The ratio is the median of eight within-round CPU ratios. A win means lower CPU in the same round.

| Trial | Input | One slot | Four slots | Eight slots | Eight / one | Eight-slot wins |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| First | Normal | 444.4 / 81.85 | 466.8 / 79.64 | 435.1 / 78.15 | 0.987 | 4/8 |
| First | Long | 284.3 / 84.94 | 321.5 / 82.63 | 243.3 / 79.81 | 0.966 | 7/8 |
| Repeat | Normal | 212.8 / 81.94 | 178.5 / 79.79 | 190.5 / 77.73 | 0.970 | 5/8 |
| Repeat | Long | 216.9 / 85.13 | 226.4 / 82.94 | 212.9 / 79.51 | 0.951 | 4/8 |

The most repeatable gain was a 3.70–5.62 MiB reduction in median peak process RSS for eight slots relative to one. Peak RSS includes allocations made throughout the run. It cannot tell us how many bytes remain in a pool. Paired CPU ratios suggest a smaller 1.3–4.9% improvement, with substantial variation between rounds.

## Cloudflare Workers

On December 27, 2026, eight clients sent bursts to four separate Workers through DFW. The [normal and long fixtures](runtime-inputs.js) contained 16,384 records in 67,676 and 98,060 bytes. A preliminary warm-up returned an unexpected response. Its cause is unknown. We discarded that attempt, checked all four endpoints, and restarted the full series outside the preflight window.

Runs [A](../results/group-pool-a8.json) and [D](../results/group-pool-d8.json) sent the body immediately. Runs [B](../results/group-pool-b8.json) and [C](../results/group-pool-c8.json) paused for 200 ms after writing 16 KiB to encourage overlap. Each Worker occupied every position once per distribution over four timed rounds per run. All 1,280 responses and outcomes passed. All 1,024 timed requests reused a connection and none reported the first request in an isolate.

The single slot hit on **255 of 256** timed requests. The one fallback used a length-sized allocation for a long immediate upload. Both adaptive pools hit on **256 of 256**. All three reusable policies hit on every paced upload. Eight simultaneous client uploads did not reliably cause contention for a single slot. These measurements cannot distinguish how the edge buffered or distributed requests.

The [Analytics data](../results/group-pool-metrics.json) contain 945 observations. Unique response sizes identify 198 warm-ups and 747 timed samples. Two observations matching the final Worker and input of run A have a timestamp in the second starting 144 ms after the client's end time. The report allows 144 ms of clock skew and requires each sample to match exactly one run. The shortest gap between runs exceeded 26 seconds.

Each cell shows the sampling-interval-weighted **mean Worker CPU in µs / p95 isolate memory in MiB**. The last column lists unweighted sample counts in policy order. No timed sample reported startup CPU or GC time. All reported one 64 KiB Wasm page. Median isolate memory ranged from 1.71 to 1.72 MiB for reusable policies and from 2.06 to 2.32 MiB for sized reads.

| Upload | Input | Sized | One slot | Four slots | Eight slots | Samples |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Immediate | Normal | 783.7 / 3.50 | 691.9 / 1.74 | 755.8 / 1.73 | 737.5 / 2.01 | 46 / 38 / 37 / 41 |
| Immediate | Long | 934.2 / 3.59 | 799.0 / 1.84 | 840.0 / 1.74 | 781.3 / 1.74 | 51 / 41 / 37 / 40 |
| Paced | Normal | 805.0 / 3.75 | 764.5 / 2.11 | 703.3 / 1.75 | 692.2 / 2.01 | 52 / 51 / 53 / 47 |
| Paced | Long | 933.4 / 3.84 | 928.6 / 2.11 | 775.1 / 1.75 | 815.7 / 2.02 | 50 / 57 / 55 / 51 |

The paced long uploads illustrate the uncertainty. Eight slots used 808.0 µs against 1,146.1 µs for one in run B, then 823.5 µs against 724.3 µs in run C. Both had identical hit counts. Analytics cannot link individual CPU measurements to buffer decisions. A single network path and two runs per mode give little evidence for a general CPU advantage from additional slots.

## Recommendation

Keep one slot for compact workloads with high reuse like this DFW trial. Consider the adaptive reader when eligible requests frequently fall back because the slot is busy. Measure that rate with the application's actual traffic and choose a budget based on simultaneous demand per isolate. With sustained eight-way overlap in local workerd, eight slots avoided seven fresh allocations per burst at the cost of up to 901,376 additional retained bytes. All policies still copy each compact byte into Wasm once. This comparison holds the reducer and input format fixed. See the [earlier JS comparison](runtime.md) for the effect of changing those variables.

## Reproduce

Run `node bench/groups/runtime-report.js --pool` to check the recorded runs and print CPU, memory, GC, client latency, and both local trials. Run `node --test test/group-pool.test.js test/group-runtime.test.js test/windows.test.js` after `npm run build:groups:lookahead`. The [staging instructions](../staging/README.md#compare-adaptive-group-pools) cover both upload modes, the Linux test, and another live trial.
