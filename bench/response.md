# Rattle JSON responses in workerd

**Keep the existing router as the default.** Writing JSON directly in Rattle shortened the synchronous Fetch handler by 19.4% in the stage test. Across the four short HTTP paths, throughput changed by −1.9% to +0.7% versus the same Akashi lookup with JS serialization. Peak process memory was slightly higher in every suite. The [new Worker](../examples/response/README.md) is an opt-in example of returning bounded bytes from Rattle without Rust or an allocator.

## What each Worker does

- **Hono** uses RegExpRouter or TrieRouter to match the path, then calls `Response.json()`.
- **JS reply** uses Akashi lookup compiled to Wasm, converts the capture to a JS string, and calls `Response.json()`.
- **Rattle reply** compiles Akashi lookup and the JSON writer into the same module. One Wasm invocation writes the status, media type, length, and UTF-8 body. JS checks the metadata and creates a Fetch response from the byte view.

All variants share the GET policy and URL parsing. Both Akashi variants use one 64 KiB Wasm page and enable the same first-segment index for the 256-route test. The module grew from 4,128 to 5,900 bytes with the Rattle writer. The output buffer and descriptor occupy 8,248 bytes of the existing host region.

## Synchronous CPU time

The [stage driver](stages.py) runs 4,096 iterations per batch inside workerd. It rotates the stages, skips five warm-up batches per stage, and checks the returned checksums. [Median CPU time](results/response-stages.json) across 15 batches fell from 1,668 ns to 1,344 ns per Fetch call. The Rattle reply was faster in 11 batches. The benchmark reuses four Request objects and reads the response status. HTTP transport and body consumption are outside this measurement.

## End-to-end results

The [HTTP driver](run.py) rotates process order. Each variant runs in a fresh local workerd process per round. Twelve clients reuse connections, send 2,000 warm-up requests per case, and verify the status and full body of every response. The table reports median requests per second. The [short paths](results/response-router-http.json) ran six rounds and the [rotating table](results/response-large-http.json) ran eight, with 20,000 measured requests per case. The [wildcard captures](results/response-captures-http.json) ran six rounds of 5,000 measured requests per size.

| Workload | Hono RegExpRouter | JS reply | Rattle reply | Rattle vs. JS reply |
| --- | ---: | ---: | ---: | ---: |
| `/health` | 57,469 | 56,067 | 56,462 | +0.7% |
| `/users/42?tab=info` | 54,566 | 54,145 | 53,112 | −1.9% |
| `/assets/css/app.css` | 49,010 | 47,882 | 47,079 | −1.7% |
| `/org/a/items/42` | 48,788 | 46,826 | 46,153 | −1.4% |
| 256 rotating hits | 56,346 | 55,987 | 56,155 | +0.3% |
| 64-byte capture | 60,151 | 59,182 | 59,824 | +1.1% |
| 1,024-byte capture | 50,221 | 49,710 | 50,607 | +1.8% |
| 8,184-byte capture | 23,608 | 24,569 | 24,691 | +0.5% |

Hono TrieRouter led the 256-route test at 58,457 requests/s. It beat the Rattle reply in seven of eight rounds. The two Akashi variants each won four rounds against the other.

The longest path reached the Worker limit of 8,192 characters. The Rattle reply beat RegExpRouter by 4.6% in median throughput and led in all six rounds. Its median p95 latency was higher at 615 µs, compared with 594 µs for Hono and 581 µs for the JS reply. Main-thread CPU per request was 37.24, 39.30, and 37.67 µs respectively. These captures consist of repeated ASCII bytes. The measurements do not cover a mix of escapes or realistic traffic frequencies.

The [first Rattle implementation](results/response-scalar-captures-http.json) checked every byte for JSON escapes. Its longest-path throughput was 21,646 requests/s, 11.3% below the JS reply in that run. The [updated scanner](../examples/response/reply.rt) accepts eight plain UTF-8 bytes at a time using little-endian loads, then switches to scalar checks when needed. The runs used the same settings but were recorded separately.

| Median peak workerd RSS, MiB | Hono RegExpRouter | JS reply | Rattle reply |
| --- | ---: | ---: | ---: |
| Four short paths | 165.51 | 173.32 | 174.07 |
| 256 rotating hits | 96.15 | 110.09 | 110.72 |
| Three capture sizes | 98.41 | 100.62 | 102.02 |

Compare values within each row. The workloads run different numbers of requests per process. RSS includes workerd and V8. These local tests do not measure production edge latency, per-isolate memory, or cold starts.

## Reproduce

Use the [SDK prerequisites](../README.md#quick-start), Akashi, Python 3, Go, and Linux procfs. The recorded system used an AMD Ryzen AI Max+ 395, workerd 2026-12-16, Hono 5.0.3, Node.js 26.13.1, Go 1.27.3, and Binaryen 125. Choose available CPUs on your machine. Run `npm run bench:response` for the shorter stage and four-route comparison. The full run used the following commands.

```sh
npm run build:router
npm run build:response
taskset -c 2 python3 bench/stages.py
export WORKERD_CPUS=4-7 CLIENTS=12
ROUNDS=6 COUNT=5000 taskset -c 8-15 python3 bench/run.py --captures
ROUNDS=6 COUNT=20000 taskset -c 8-15 python3 bench/run.py --router --response
ROUNDS=8 COUNT=20000 taskset -c 8-15 python3 bench/run.py --large --response
```

The results go to `build/stages.json` and `build/response-{captures,router,large}-http.json`. To reproduce the earlier scalar run, use revision `6bbc5d7` in a separate checkout and rebuild both modules before running the capture test.
