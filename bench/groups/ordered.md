# Schema-directed matching for grouped statistics

Use the [ordered hint](../../examples/groups/README.md#try-ordered-field-matching) as an experiment for stable JSON producers. Keep the default for general traffic. On a 256 KiB input in declaration order, median workerd CPU fell **13.4%**, but on Cloudflare the zero-start mean rose **0.6%** and each implementation won two of the four runs. The deployed results do not establish a reliable improvement for that layout.

The local cost depends on where a row differs from the schema. At 1 MiB the ordered path saved 10.6% with an extra trailing member but cost 8.8% more when the measurement came first. The extra member allows the matcher to reuse the fields it has already checked. Reversed input pays for an unsuccessful first comparison.

## Matcher and controls

The [ordered hint](../../examples/groups/README.md#try-ordered-field-matching) specializes grouped statistics for a common JSON layout. The generated path compares a quoted key and colon, including a fixed Boolean and comma when applicable, in one or two overlapping words. It reads up to three decimal digits directly and uses the existing unsigned parser for longer values. A key mismatch resumes the standard matcher at a complete member boundary. An ambiguous token can restart the row. Both paths validate the suffix before adding to any group.

The [generator](generate.js) emits both declarations from the same schema. They use identical predicates and 16 overlapping ranges, and differ only by the hint. The [fixtures](ordered-inputs.js) preserve values, record count, and 64-byte line length.

- **Declared** uses `cached`, `status`, then `duration_ms`. Some rows fail a predicate, so declaration order does not guarantee a fast match.
- **Reversed** starts with `duration_ms` and forces a miss on the first key.
- **Extra** appends `"v":1` after the measurement, replacing padding. The matcher must validate the extra member.

Both routes use Hono, the same four-window reader and cleared spare, typed totals, and the Wasm JSON encoder. Each pair receives identical uploads. The [probe](ordered-probe.js) adds trailing JSON whitespace to identify the six workloads by response length, from 1,024 to 1,029 bytes. Each HTTP client verifies the padded body against independently computed results. The compared routes share a 38,677-byte module and one 64 KiB page per instance. Built separately with the same encoder, the standard module was 30,756 bytes and the ordered module was 32,364 bytes. The gated dual-route bundle was 26.20 KiB gzip.

## Resident kernel

The [Node.js driver](ordered-kernel.js) keeps 256 records in a 16 KiB block in Wasm memory. It alternates call order, warms up for 12 rounds, and measures 48 paired rounds of 2,048 calls per path using calling-thread CPU time. Each batch verifies all returned words and checks that the input bytes are unchanged. This measures the Wasm call, record scanning, matching, and range updates. It excludes HTTP, input copying, and JSON response production. See the [raw kernel samples](../results/group-ordered-kernel.json).

The local tables show medians for each route. Change divides the ordered median by the standard median and subtracts one. The paired difference is the median of ordered minus standard within each round. Wins count rounds with lower ordered CPU.

| Input | Layout | Standard ns/row | Ordered ns/row | Change | Paired difference ns/row | Wins |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| resident | declared | 54.36 | 43.76 | -19.5% | -11.42 | 46 / 48 |
| resident | reversed | 53.27 | 55.17 | 3.6% | 1.86 | 13 / 48 |
| resident | extra | 57.06 | 47.56 | -16.6% | -9.48 | 48 / 48 |

## Local workerd

The [HTTP driver](../group_phases.py) ran workerd 2026-12-16 on CPU 4 with a persistent loopback client on CPU 7. Each trial used a fresh process per input size. See [trial one](../results/group-ordered-http-one.json), [trial two](../results/group-ordered-http-two.json), and [trial three](../results/group-ordered-http-three.json). Each case received 48 warm-ups and 18 measured batches per trial. Batches included 256, 96, or 32 requests for 16, 256, or 1,024 KiB. The six cases rotated through every position and every pair of adjacent positions over each six-round cycle.

All 124,416 timed responses passed. An earlier pilot reused the first request body for every case. Those measurements were discarded. The corrected driver preserves the body per route and verifies that there are three distinct matching pairs before timing. Host activity varied during testing, so the paired differences and win counts are useful alongside the medians.

| KiB | Layout | Standard µs/request | Ordered µs/request | Change | Paired difference µs | Wins |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 16 | declared | 70.98 | 65.85 | -7.2% | -5.02 | 39 / 54 |
| 16 | reversed | 77.22 | 71.10 | -7.9% | -1.38 | 31 / 54 |
| 16 | extra | 72.93 | 69.28 | -5.0% | -2.78 | 38 / 54 |
| 256 | declared | 354.10 | 306.66 | -13.4% | -40.92 | 52 / 54 |
| 256 | reversed | 360.31 | 370.70 | 2.9% | 13.13 | 15 / 54 |
| 256 | extra | 366.59 | 332.44 | -9.3% | -32.60 | 51 / 54 |
| 1024 | declared | 1247.40 | 1095.30 | -12.2% | -159.78 | 51 / 54 |
| 1024 | reversed | 1288.49 | 1402.35 | 8.8% | 96.78 | 8 / 54 |
| 1024 | extra | 1314.47 | 1175.72 | -10.6% | -125.68 | 46 / 54 |


## Cloudflare Workers

One temporary deployment served four runs at DFW on December 22, 2026 (US Central time). The client ran [four lanes](../results/group-ordered-a4.json), [eight lanes](../results/group-ordered-b8.json), [eight lanes](../results/group-ordered-c8.json), and [four lanes](../results/group-ordered-d4.json) on the same version. Each run sent seven initial and warm-up requests and then six rounds of balanced bursts. Both routes required the same temporary private key.

CPU uses [sampled Analytics data](../results/group-ordered-metrics.json). Each pair of numbers lists standard first and ordered second. Mean CPU and nearest-rank percentiles use sample interval weights. Counts are unweighted. The zero-start comparison removes samples with positive recorded startup CPU. The declared standard path receives the first request of each run, so including startup can skew comparisons. Zero-start samples can still include warm-ups. Wins count runs with a lower ordered zero-start mean.

| Layout | Samples | Mean CPU µs | Zero-start samples | Zero-start mean µs | Change | Zero-start p50 µs | Zero-start p95 µs | Wins |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| declared | 65 / 53 | 1885.7 / 1456.3 | 54 / 53 | 1448.1 / 1456.3 | 0.6% | 1275 / 1359 | 2445 / 2045 | 2 / 4 |
| reversed | 59 / 64 | 1576.4 / 1444.2 | 59 / 64 | 1576.4 / 1444.2 | -8.4% | 1350 / 1269 | 2580 / 2373 | 3 / 4 |
| extra | 54 / 52 | 1519.9 / 1390.8 | 54 / 52 | 1519.9 / 1390.8 | -8.5% | 1290 / 1236 | 2531 / 2305 | 3 / 4 |

All 892 responses matched their expected status and body and had matching invocation logs. The 347 Analytics samples included 11 starts, all on the declared standard route. The warm comparison is sensitive to sampling. One declared ordered sample had weight 50 out of a total weight of 179. With equal weights, the zero-start means for declared input were 1,478.0 and 1,512.6 µs. Neither calculation supports a consistent CPU saving on that input.

The reversed comparison favored different implementations locally and on Cloudflare. The trailing-member case had the same direction in both environments. These results apply to this single deployment, input distribution, and workload. Each sample reported 65,536 bytes of linear memory. Both routes shared the same instance when they landed on the same isolate, so this trial does not compare independent isolate memory footprints.

Two Analytics timestamps were 01:40:49 UTC, 81 ms past the recorded end of the second run. We allowed an 81 ms clock tolerance for the per-run counts. Runs were more than 23 seconds apart, and every sample matched exactly one run. The pooled means do not depend on this tolerance. The temporary Worker and private trial files were removed, and the original account list was verified.

### Client latency

Each cell shows p50 / p95 milliseconds through the last response byte. The two runs at each concurrency level provide 48 timed requests per cell with four clients and 96 with eight. The remaining 28 initial and warm-up requests are excluded here.

| Clients | Layout | Standard | Ordered |
| ---: | --- | ---: | ---: |
| 4 | declared | 301.9 / 381.9 | 333.5 / 381.2 |
| 4 | reversed | 327.1 / 378.6 | 334.2 / 378.9 |
| 4 | extra | 328.1 / 372.1 | 331.9 / 374.6 |
| 8 | declared | 196.6 / 405.6 | 205.5 / 388.7 |
| 8 | reversed | 197.0 / 392.5 | 200.7 / 383.7 |
| 8 | extra | 197.4 / 394.6 | 199.3 / 391.6 |

Client medians were higher on the ordered route in all six comparisons. At eight clients p95 was lower for all three layouts. The variation across runs and the reversal between median and tail results make this a poor basis for changing the default.

## Correctness checks

The [differential tests](../../test/group-ordered.test.js) compare every result word with the default aggregate after replacing each byte of a representative row with every possible value, deleting bytes, and truncating the row. They also exercise 20,000 seeded mutations, all six field orders, duplicate and escaped keys, invalid suffixes, noncanonical numbers, and custom schemas with short and long names. Concurrent requests check the exact final JSON. These checks provide evidence for the covered cases and cannot prove equivalence for every possible byte stream.

## Reproduce

Use the [grouped Worker setup](../../examples/groups/README.md#run-the-example) and available Linux CPUs. The kernel driver uses Node.js with `process.threadCpuUsage()`. The HTTP driver writes `build/group-ordered-http.json` on each run. Keep separate copies when repeating it.

```sh
npm run test:groups
taskset -c 2 node bench/groups/ordered-kernel.js
ROUNDS=18 WORKERD_CPUS=4 taskset -c 7 npm run bench:groups:ordered
node bench/groups/ordered-report.js
node bench/staging/report.js --group-ordered --clock-skew-ms=81 bench/results/group-ordered-{a4,b8,c8,d4,metrics}.json
```

The last two commands use the recorded samples offline. See the [deployment procedure](../staging/README.md#compare-ordered-field-matching) for new trials. To compare module sizes, run these after generating the schemas.

```sh
for name in g16 ordered; do
  bash tools/json.sh --groups-output-hybrid "build/$name.wasm" "build/groups/$name.rt"
done
wc -c build/{g16,ordered,groups-ordered}.wasm
```
