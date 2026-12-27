# JSONL, gzip, and fixed-width uploads

For this 16,384-row workload, **gzip had the lowest median client latency**. **Eight-byte binary had the lowest producer and Worker CPU**. Neither path demonstrated a 10× reduction in client latency or Worker CPU.

The strongest combined CPU comparison was **9.30×** from JS with compact JSONL to Rattle Wasm with binary. Holding the input constant gave **3.02×** for JSONL and **2.74×** for binary. Switching the Wasm Worker from JSONL to binary gave **3.08×**. The binary result combines a different representation with a specialized reducer. Both Workers use Hono.

## What changed

The [upload study](upload.md) found that writing large request bodies could dominate the time observed by the caller. This experiment changes the body size while holding the source records, filter, 16 cumulative groups, and response values constant. The three formats are benchmark routes. Existing example endpoints still use JSONL.

The [seeded input](wire-inputs.js) varies cache flags, 2xx and 5xx statuses, and durations. One draw in 32 uses the entire unsigned 32-bit duration range. The other draws range from 0 to 192 ms. Each response counts every record and reports count, sum, minimum, and maximum for uncached 2xx rows under each threshold from 10 through 160 ms. A separate reference filters rows for each threshold and checks every response.

| Request body | Bytes | Producer CPU (ms) | Producer elapsed (ms) |
| --- | ---: | ---: | ---: |
| Compact JSONL | 779,433 | 4.352 | 4.354 |
| gzip JSONL | 84,788 | 5.848 | 5.855 |
| Binary | 131,072 | 0.265 | 0.264 |

The [producer](wire-encode.js) starts with typed objects on the same Intel Mac client running Node.js 24.18.0. It serializes each JSON row without padding and adds LF. The gzip path includes JSON serialization and synchronous level 1 compression. The binary path checks field types and ranges while packing. These [measurements](../results/group-wire-encode.json) are medians across 60 rounds after 12 warm-up rounds. Each observation averages 16 encodes for timer resolution. Thread CPU excludes other threads. If a client already has JSONL, conversion to typed objects would cost extra.

The [reader](wire.js) selects the format from a checked route and case label. It decompresses an explicit `application/gzip` body with `DecompressionStream` and caps accepted output at 1 MiB in addition to the staging upload limit. The input uses no HTTP content coding. JSON lines must fit the existing 32,192-byte window. Both JSONL paths share the same reducer in each Worker.

The [Rattle reducer](binary.rt) reads one little-endian word per complete record. The [JS control](js-report.js) reads two little-endian words through a DataView. Both use the following layout.

| Offset | Width | Field |
| ---: | ---: | --- |
| 0 | 2 | Unsigned HTTP status |
| 2 | 1 | Cached flag, zero for false and one for true |
| 3 | 1 | Reserved, zero |
| 4 | 4 | Unsigned duration in milliseconds |

Only a low word in 200 through 299 qualifies. Nonzero flag or reserved bytes exclude that row from all groups. Every complete row counts toward the record total. A partial final row rejects the request with HTTP 400. The binary format carries exactly three fields. It cannot preserve extra JSON properties.

## Client latency

The client sent 1,008 requests through DFW on December 27, 2026. All matched the expected output and invocation outcome. The [first four-client run](../results/group-wire-a4.json), [two](../results/group-wire-b8.json) [eight-client runs](../results/group-wire-c8.json), and [last four-client run](../results/group-wire-d4.json) used one deployment per implementation. Each run warmed both origins at full concurrency with all three formats, then exercised all six permutations of format order. The first implementation alternated each round. Each burst targeted one origin and format. All 864 timed requests reused connections and none reported the first request on an isolate.

Times below are milliseconds for prebuilt bodies. Each row has 48 timed requests at four clients or 96 at eight. Write measures socket readiness through the Node HTTP finish event. Wait runs from finish to response headers. The network may still be delivering bytes after finish. Invocation wall time can overlap these intervals. Each column uses its own nearest rank.

| Clients | Worker | Input | Write p50 | Wait p50 | Worker wall p50 | Client p50 | Client p95 |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |
| 4 | JS | JSONL | 498.09 | 94.15 | 10 | 594.31 | 730.40 |
| 4 | JS | gzip | 0.37 | 125.89 | 8 | 127.21 | 164.80 |
| 4 | JS | Binary | 30.48 | 93.54 | 2 | 153.91 | 215.32 |
| 4 | Wasm | JSONL | 503.73 | 88.61 | 5 | 594.20 | 710.47 |
| 4 | Wasm | gzip | 0.38 | 121.75 | 5 | 123.24 | 154.27 |
| 4 | Wasm | Binary | 30.80 | 100.12 | 1 | 147.96 | 213.65 |
| 8 | JS | JSONL | 564.62 | 95.78 | 10 | 663.16 | 770.79 |
| 8 | JS | gzip | 0.54 | 150.12 | 8 | 151.52 | 234.56 |
| 8 | JS | Binary | 59.94 | 110.08 | 2 | 170.25 | 250.31 |
| 8 | Wasm | JSONL | 544.24 | 90.89 | 5 | 641.56 | 784.03 |
| 8 | Wasm | gzip | 0.48 | 147.10 | 5 | 148.60 | 370.46 |
| 8 | Wasm | Binary | 61.02 | 111.52 | 1 | 171.92 | 295.05 |

Binary beat JSONL by burst median in all 24 rounds on each Worker. Gzip beat binary in all 24 Wasm rounds and 23 JS rounds. Moving from JS JSONL to Wasm gzip cut client p50 by a factor of 4.82 at four clients and 4.46 at eight. The eight-client Wasm gzip p95 was higher than both JS gzip and Wasm binary. Separate origins, one network path, and a small number of bursts limit the inference about tail latency.

## Worker CPU and memory

The [807 Analytics observations](../results/group-wire-metrics.json) cover warm-ups and timed traffic at both concurrency levels. Analytics cannot identify individual client requests. Deployment versions distinguish JS and Wasm. Spaces after the same JSON result produce 1,024, 1,025, and 1,026 response bytes for JSONL, gzip, and binary. This adds the same padding operation to both Workers. The table gives raw observation counts and uses the reported sampling intervals as weights for means and percentiles.

| Worker | Input | Samples | CPU mean (µs) | CPU p50 (µs) | CPU p95 (µs) | Memory p50 (MiB) | Memory p95 (MiB) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| JS | JSONL | 133 | 7,332.0 | 5,541 | 12,836 | 4.06 | 6.26 |
| JS | gzip | 131 | 7,784.9 | 7,353 | 11,890 | 4.23 | 6.75 |
| JS | Binary | 155 | 2,156.8 | 1,346 | 6,056 | 4.06 | 6.33 |
| Wasm | JSONL | 135 | 2,428.0 | 1,933 | 6,000 | 3.84 | 8.18 |
| Wasm | gzip | 131 | 4,076.5 | 3,866 | 6,217 | 5.72 | 9.03 |
| Wasm | Binary | 122 | 788.3 | 752 | 1,373 | 4.09 | 7.42 |

The first warm-up used JSONL. All 23 observations reporting startup CPU fell into that group. Restricting the comparison to observations with zero startup CPU gives 6,848.1 µs for JS JSONL and 2,076.1 µs for Wasm JSONL. The JS JSONL to Wasm binary ratio falls to **8.69×**. This filter still includes warm-ups. The same-format binary comparison is unchanged.

The Wasm module used one 64 KiB page. The memory columns measure the entire isolate, including state shared by the three formats within each deployment. The binary medians were close, and the Wasm binary p95 was higher. Wasm gzip increased mean CPU by 68% over Wasm JSONL and had the highest median isolate memory. These data do not establish a memory advantage for binary or a general advantage over Hono applications.

## Decision and reproduction

For a producer that already emits JSONL and faces slow uploads, test gzip against its latency and CPU budgets. For a controlled producer with typed records and a CPU budget, the fixed layout is the stronger option. Keep both formats experimental. A useful next comparison would pack common values into four bytes with an escape for larger values and measure whether preserving the full integer ranges still beats gzip on bytes and binary on CPU. Include a second distribution with frequent large durations to expose the escape cost.

Run the offline report from the repository root. It verifies the sample order, lanes, successful outcomes, response size groups, and client time windows. It also prints the separate concurrency groups and per-run medians.

```sh
node bench/groups/wire-report.js
```

See the [private staging procedure](../staging/README.md#compare-wire-formats) for another live trial. The [tests](../../test/group-wire.test.js) cover fragmented and overlapping requests, threshold and integer boundaries, invalid flags, truncated frames, decompression errors, expansion limits, and the six-order schedule.
