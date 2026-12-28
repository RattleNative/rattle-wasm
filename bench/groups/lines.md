# SIMD scanning for grouped JSON Lines reports

On Cloudflare, Hono JS used **4.96× and 4.06×** the sampled mean CPU of the SIMD Akashi Worker for the same JSONL bodies. Median isolate memory fell from 3.38 to 1.71 MiB. The original ordered Wasm Worker still had the lowest median client latency.

The [follow-up study](generated.md) generates SIMD checks from a schema and cycles through all six field orders.

## Comparison

Each Worker serves `POST /events` with Hono. Within each case the four variants receive identical JSONL bytes and produce the same unpadded JSON report. The report counts every line and computes count, sum, minimum, and maximum for 16 cumulative duration thresholds from 9 to 159 ms. Only uncached 2xx responses contribute measurements. The grouped API defaults are unchanged.

| Worker | Reader and accumulation | Wasm module | Initial linear memory |
| --- | --- | ---: | ---: |
| jsrows | JS with JSON.parse and cumulative bins | None | None |
| ordered | Generated Akashi ordered matcher and cumulative bins | 40,668 bytes | 64 KiB |
| simdrows | SIMD with Akashi fallback and a duration histogram | 40,668 bytes | 64 KiB |
| rasonrows | SIMD with Rason Direct fallback and a duration histogram | 49,848 bytes | 128 KiB |

The [HTTP adapter](runtime.js) uses the same four-window BYOB reader and one cleared spare per Worker. The JS control uses the existing JS report implementation. All Wasm Workers use the same window size, result layout and JSON encoder. The two Akashi deployments contain identical Wasm modules and select different exports at startup. The Rason build uses the [pinned Direct source](../../tools/rason.sh) and its two-page scratch profile. The adapter maps the two crate namespaces to the same exports before serving traffic.

## Recognizing one complete row

The [Rattle probe](lines.rt) checks the leading bytes of the remaining window before searching for the next LF. It recognizes the following key order, compact punctuation, a Boolean, a three-digit status, and one through ten decimal digits for the duration.

```json
{"cached":false,"status":204,"duration_ms":53}
```

SIMD comparisons check the fixed bytes. A digit mask locates the first non-digit of the duration. The probe checks the closing brace and LF, including every space if the producer padded the record to 64 bytes. It consumes only a verified row. The last 16-byte load can start at offset 43, so a remaining window shorter than 59 bytes takes the fallback even when its final row has the right layout.

The probe needs at most three digits for a qualifying duration. Larger canonical integers exceed every threshold. Leading zeros or overflow would invalidate the measurement and give the same empty contribution. An excluded row still increments the record count. This shortcut is specific to the report and must not be used to validate JSON or extract arbitrary fields.

On a miss, the existing line scanner finds the first LF or the end of the window. Only that row goes to the [ordered matcher](lines-akashi.rt) or [Rason Direct](lines-rason.rt). Rason retains its header cache across misses within a window. The next row can take the fast path again. Both variants use the [same prefix scan](../../examples/groups/frequencies.rt) as the [compact histogram](histogram.md). The comparison with ordered includes framing, field checks, and aggregation together.

The [tests](../../test/line-comparator.js) compare each variant with the ordered control across 40,448 byte substitutions, every prefix of the three fixtures, mixed valid and malformed rows, duplicate keys, escaped names, and empty lines. Separate checks use independently computed totals, full windows, concurrent transfers, and recovery after a rejected upload.

## Local results

The [fixtures](line-inputs.js) keep the original records for normal, mixed, reversed, and padded cases. Mixed moves the duration first on every eighth row. Reversed does so on every row. The key permutations preserve each LF offset. Padded inserts spaces before LF. Long uses the [second duration distribution](compact.md#two-distributions) with many more large unsigned values. The normal and long bodies match the JSONL control from the previous study byte for byte.

### Resident Wasm kernel

The [driver](lines-kernel.js) ran on logical CPU 2 with Node.js 26.13.1. Each method reduced 500 resident records per call, with no HTTP, host input copy, or response encoding in the timed interval. Six warm-up and 18 measured rounds rotated all six call orders. Each observation includes 1,024 calls and checks the final 65 words and unchanged input after timing. Values are median thread CPU in ns per record. Speedups use the median ratio within each round from the [recorded batches](../results/group-lines-kernel.json).

| Input | Ordered | SIMD Akashi | SIMD Rason | Ordered / SIMD Akashi | Ordered / SIMD Rason |
| --- | ---: | ---: | ---: | ---: | ---: |
| Normal | 31.19 | 7.79 | 7.80 | 4.00× | 4.00× |
| Long | 35.08 | 7.80 | 8.76 | 4.50× | 4.25× |
| Mixed | 33.12 | 11.69 | 44.81 | 2.83× | 0.74× |
| Reversed | 44.82 | 46.75 | 286.44 | 1.00× | 0.16× |
| Padded | 37.02 | 7.80 | 7.79 | 4.75× | 4.75× |

### Complete local requests

The [Linux driver](../group_runtime.py) used workerd 2026-12-16 on CPU 4 and a loopback client on CPU 7. Each request contained 16,384 rows. Each of 320 fresh processes handled 48 warm-ups and 96 measured requests, for 46,080 verified responses. The eight-client case held each connection after 4,096 bytes for 5 ms to force overlap. Each Worker reported 768 of 768 buffer hits per serial case and 96 of 768 at eight clients.

Each cell shows the median main-thread CPU in µs per request and median process peak RSS in MiB across [eight rotated rounds](../results/group-lines-local.json). RSS includes startup. It cannot be compared directly with the Cloudflare isolate metric.

| Input | Clients | JS | Ordered | SIMD Akashi | SIMD Rason |
| --- | ---: | ---: | ---: | ---: | ---: |
| Normal | 1 | 2,707.4 / 82.30 | 1,131.1 / 83.40 | 534.6 / 82.05 | 727.4 / 84.33 |
| Normal | 8 | 2,672.3 / 107.42 | 961.5 / 96.96 | 531.5 / 95.50 | 549.9 / 97.89 |
| Long | 1 | 2,699.0 / 82.34 | 977.2 / 83.21 | 529.4 / 81.77 | 546.1 / 84.35 |
| Long | 8 | 2,719.6 / 109.24 | 1,031.6 / 99.56 | 556.6 / 97.53 | 572.8 / 99.46 |
| Mixed | 1 | 2,557.9 / 82.49 | 942.6 / 83.83 | 581.6 / 83.89 | 1,090.0 / 85.68 |
| Mixed | 8 | 2,701.7 / 107.04 | 1,005.3 / 97.33 | 626.9 / 97.62 | 1,147.6 / 97.92 |
| Reversed | 1 | 2,539.7 / 82.64 | 1,097.7 / 83.76 | 1,103.1 / 83.50 | 5,022.5 / 84.88 |
| Reversed | 8 | 2,665.0 / 107.21 | 1,176.1 / 98.07 | 1,171.6 / 97.34 | 5,108.1 / 99.46 |
| Padded | 1 | 2,925.8 / 83.28 | 1,077.1 / 83.79 | 601.9 / 82.36 | 593.6 / 84.73 |
| Padded | 8 | 2,946.9 / 109.36 | 1,141.2 / 99.27 | 624.7 / 97.20 | 626.7 / 99.07 |

SIMD Akashi reduced paired CPU by 44.5–46.9% on normal and long inputs. When one in eight rows changed order, the savings were 37.5–38.1%. With every row reversed the difference fell below 1%. The Rason variant used 13.7–15.7% more CPU than ordered on mixed input and 4.38–4.58 times as much on reversed input. These are within-round comparisons. Individual medians can differ, especially in the first serial case.

## Cloudflare Workers

Four independent temporary Workers received [four](../results/group-lines-a4.json), [eight](../results/group-lines-b8.json), [eight](../results/group-lines-c8.json), and [four](../results/group-lines-d4.json) concurrent requests per burst through DFW on December 27, 2026. Normal bodies contained 779,433 bytes and long bodies contained 834,987 bytes. Every Worker occupied each position once per input over four timed rounds per run.

A preliminary warm-up for ordered returned an unexpected response. Its cause is unknown. We discarded that attempt, added failure diagnostics to the client, and restarted the series outside the measurement window. All 960 responses and invocation outcomes passed in the completed runs. All 768 timed requests reused connections and one reported an isolate's first request. Each Akashi Worker hit its spare on all 192 timed requests. JS and Rason each hit on 189.

The [908 Analytics observations](../results/group-lines-metrics.json) include 188 warm-ups and 720 timed samples, separated by the four natural response sizes. One observation from the final ordered burst has a timestamp in the second starting 87 ms after the client finished. The report allows 87 ms of clock skew and requires a unique run for each observation. Gaps between runs exceeded 25 seconds. Individual Analytics observations cannot be joined to client requests.

CPU and isolate memory use sampling interval weights across both concurrency levels. Sample counts are unweighted. The table retains the one timed JS sample with startup CPU. Excluding it changes the normal JS mean from 7,443.0 to 7,417.1 µs. Client medians include sending a prebuilt body and reading the response, with 96 requests per row.

| Input | Worker | Samples | CPU mean / p50 / p95 (µs) | Memory p50 / p95 (MiB) | Client p50 (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| Normal | JS | 96 | 7,443.0 / 6,219 / 14,497 | 3.38 / 3.89 | 504.78 |
| Normal | Ordered | 92 | 2,440.7 / 2,263 / 3,717 | 1.71 / 1.98 | 385.12 |
| Normal | SIMD Akashi | 88 | 1,500.6 / 1,450 / 2,326 | 1.71 / 1.99 | 394.93 |
| Normal | SIMD Rason | 87 | 1,595.1 / 1,495 / 2,428 | 1.78 / 2.28 | 397.61 |
| Long | JS | 91 | 6,981.5 / 6,040 / 11,248 | 3.38 / 4.39 | 523.71 |
| Long | Ordered | 91 | 2,605.9 / 2,361 / 4,008 | 1.71 / 1.98 | 420.63 |
| Long | SIMD Akashi | 87 | 1,719.8 / 1,685 / 2,419 | 1.71 / 1.98 | 434.56 |
| Long | SIMD Rason | 88 | 1,743.6 / 1,601 / 2,614 | 1.78 / 2.29 | 444.31 |

SIMD Akashi used 38.5% and 34.0% less sampled mean CPU than ordered, winning all four runs for both inputs. Its client median was 9.81 and 13.93 ms higher than ordered. A single network path and different origins limit the interpretation of latency differences. JS reported mean GC times of 393.1 and 376.8 µs. No timed Wasm sample reported GC time.

## Decision

Prefer the one-page SIMD Akashi variant for this specific grouped report when the producer usually emits the declared layout. Both fast paths were competitive on the two cloud inputs. The local fallback tests favor Akashi when layouts vary. The study covers these schemas and distributions only. It does not establish a general parser ranking or a tenfold gain on identical JSONL.

## Reproduce

Run the reports offline from the repository root.

```sh
node bench/groups/lines-report.js
node bench/groups/runtime-report.js --lines
```

With Akashi and the [pinned Rason checkout](../../examples/rason/README.md), build both modules and exercise their direct and HTTP paths. Select an available CPU for the Linux kernel trial. The [staging procedure](../staging/README.md#compare-jsonl-scanners-with-identical-inputs) covers the local HTTP and Cloudflare measurements.

```sh
npm run test:groups:lines
taskset -c 2 node bench/groups/lines-kernel.js > build/lines-kernel.json
node bench/groups/lines-report.js build/lines-kernel.json
```

The default coverage suite builds only the Akashi side of this comparison. The separate test command above enables both parsers.
