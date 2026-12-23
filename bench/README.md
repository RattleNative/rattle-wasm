# Local Workers benchmarks

The [grouped request breakdown](groups/phases.md) measures the cost of reading, copying, finding line endings, matching fields, and updating 16 ranges on a single Worker. It separates time to response headers from body consumption.

The [grouped stats comparison](groups/README.md) measures scaling across 2–16 overlapping measurement ranges on workerd and deployed Workers. The [grouped output experiment](groups/output.md) measures V8 allocation, CPU, and isolate memory with reusable totals and a Wasm JSON encoder. The [buffer reuse comparison](groups/reuse.md) tests both concurrency orders on fresh deployments.

The [distribution benchmark](distribution/README.md) compares one-pass histograms and summaries with two-pass Wasm and single-pass Hono JavaScript.

The [BYOB probe and copy measurements](byob/README.md) check whether incoming HTTP bodies can populate Wasm memory directly and estimate the CPU cost of copying each window.

The [bounded body study](bodies.md) checks when whole-body reads help JSON, text, and RGBA uploads on workerd and Cloudflare.

The [local transport study](transport.md) compares five RGBA reader strategies with Hono and direct Fetch. The [Cloudflare trial](staging/transport.md) separates samples by recorded startup CPU.

The [deployed RGBA comparison](staging/pixels.md) covers CPU, client latency, and isolate memory for packed JavaScript, scalar Wasm, and SIMD Wasm.

The [RGBA SIMD comparison](pixels.md) measures the cost of copies and complete requests against scalar Wasm and two Hono JavaScript implementations.

The [adaptive BYOB trial](staging/adaptive.md) separates live request sizes from a controlled overlap check in one local isolate.

The [deployed read size comparison](staging/handoff.md) covers CPU, isolate memory, and client latency with one, two, or four windows per read.

The [batched read comparison](handoff.md) measures transport, copies, empty calls, and complete JSON, text, and RGBA requests at four buffer sizes.

The [module fusion comparison](staging/fusion.md) measures three BYOB routes with either one shared Wasm page or three separate pages.

The [Cloudflare runtime trial](staging/runtime.md) compares BYOB and default reads with identical Wasm and a Hono JavaScript control across JSON Lines, words, and RGBA.

The [streaming comparison](scan.md) isolates reader overhead, SIMD word counting, trailing JSON whitespace, and host copies with matched Hono controls.

The [hybrid reports comparison](hybrid.md) pairs Akashi field matching with the Rason SIMD routines and includes Hono, CPU, and process memory controls.

The [two-page Rason comparison](mixed.md) covers negative integers, decimal values, mixed arrays, and the difference between linear capacity and process RSS.

The [Rason batch experiments](rason.md) compare header reuse and skipped integer arrays against the original decoder, both Akashi scanners, and Hono JSON.parse.

The [Rason Direct comparison](parsers.md) measures the same JSON Lines report with three Wasm parsers, including local HTTP CPU, peak memory, and module sizes.

The [generated matcher comparison](events/reports.md) measures three compile-time rules against the general scanner and compares the original event rule with its hand-written implementation.

The [event processing study](events/README.md) measures field extraction, filtering, and aggregation on JSON and JSON Lines in Hono, plain JS, and Rattle Wasm.

The [JSON validation study](json/README.md) compares Hono, plain JavaScript, original Akashi, and two versions of the SIMD scanner on single documents and batches of 256 records. It measures how structural indexing affects validation, end-to-end HTTP throughput, CPU time, and memory.

See the [direct JSON response comparison](response.md) for Rattle serialization and the [Fetch and linked Wasm study](fetch.md) for the current compatibility Worker, memory measurements, and stage timings. The [backend study](backend.md) compares generated code across Akashi and three standalone examples. The results below document earlier versions.

In the original compatibility Worker benchmark, Hono JS had higher throughput on all four routes. The hybrid Worker used about 3% less peak process memory. These results cover a specific Akashi compatibility build. They cannot predict the performance of a complete Rattle backend.

## Standalone Worker kernels

The [three independent examples](../examples/README.md) provide regression cases for compiler changes outside Akashi. Use `npm run bench:examples` after SDK setup. The [driver](examples.js) checks results against JS, warms both implementations, and alternates their order across eight timed batches. These [recorded results](results/examples.json) are median batch averages on Node.js 26.13.1. Timings include crossing into Wasm, copying input, reading output, and taking an owned copy for grayscale. They exclude compilation, HTTP, and JSON serialization.

| Workload | JS µs/call | Wasm µs/call | Wasm file bytes | Initial memory |
| --- | ---: | ---: | ---: | ---: |
| Pagination, three scalar calls | 0.006 | 0.010 | 336 | None |
| Word count, 64 B | 0.192 | 0.768 | 1,894 | 64 KiB |
| Word count, 16 KiB | 43.622 | 160.900 | 1,894 | 64 KiB |
| Grayscale, 64 B | 0.047 | 0.409 | 2,032 | 128 KiB |
| Grayscale, 16 KiB | 6.901 | 81.303 | 2,032 | 128 KiB |

JS was faster in all five cases. The byte loops offer a way to test optimizations to local variables, indexing, and memory transfers without route matching. Initial memory describes linear capacity only. Rebuild and compare on the same machine before attributing a change to the backend.

## Lookup and large tables

The [lookup study](lookup/README.md) separates the JS adapter, generated code, and route selection. It includes a compact memory profile, 256-route HTTP results, two Hono routers, and a rustc control for Akashi's radix tree.

## Direct MIR routing

The following four-route results describe [v0.1.0-poc.1](https://github.com/RattleNative/rattle-wasm/tree/v0.1.0-poc.1). The current example uses one initial Wasm page and reuses its input view. Check out that tag to reproduce the original configuration.

The [router Worker](../examples/router/worker.js) runs Akashi's unmodified lookup through the memory backend. The [JS control](regexp.js) uses Hono 5.0.3's RegExpRouter. Both use the same [Fetch adapter](../examples/router/fetch.js), raw URL path, and JSON serialization. Each has four routes. The tests cover successful GETs with identical handler IDs and capture strings. The Wasm measurements include the cost of encoding each path and decoding its borrowed capture.

These are medians from [six rounds](results/router-http.json) with alternating launch order. Each process served 2,000 warm-up requests and 20,000 measured requests per route across 12 clients. Each request was checked for the expected HTTP status and body.

| Path | Hono req/s | MIR req/s | MIR vs. Hono | p95 µs, Hono / MIR | Main-thread CPU µs, Hono / MIR |
| --- | ---: | ---: | ---: | ---: | ---: |
| /health | 52,925 | 44,136 | −16.6% | 285 / 372 | 17.59 / 21.06 |
| /users/42?tab=info | 47,827 | 46,720 | −2.3% | 310 / 309 | 19.58 / 20.10 |
| /assets/css/app.css | 44,669 | 46,074 | +3.1% | 318 / 291 | 21.07 / 20.47 |
| /org/a/items/42 | 44,291 | 42,307 | −4.5% | 311 / 326 | 21.24 / 22.37 |

The direct module used two 64 KiB pages throughout. Median peak workerd RSS was 170.59 MiB for MIR and 169.95 MiB for JS. Process memory includes V8 and the HTTP runtime. Throughput varied substantially between rounds. For example, the JS wildcard route ranged from 37,013 to 49,216 req/s. These measurements show no consistent speed or memory advantage for MIR. Prefer JS for simple routing unless sharing Rattle logic is a goal.

Reproduce this comparison with the SDK, Akashi, Go, and Linux procfs.

```sh
ROUNDS=6 npm run bench:router
```

## Compatibility Worker HTTP results

Each cell reports the median of three rounds. We started a fresh workerd process for each implementation in each round and rotated the order. For each route, 12 concurrent clients sent 2,000 warm-up requests followed by 20,000 measured requests. Each client read the response and checked its status and body before sending another request.

| Request | Hono JS req/s | Rust only req/s | Hybrid req/s | Hybrid vs. Hono | p95 µs, Hono / Rust / Hybrid |
| --- | ---: | ---: | ---: | ---: | ---: |
| GET /health | 55,362 | 51,080 | 46,903 | −15.3% | 297 / 330 / 361 |
| GET /api/42?tab=info | 54,058 | 48,778 | 47,509 | −12.1% | 277 / 312 / 314 |
| POST /size, 1 KiB | 28,871 | 25,336 | 25,183 | −12.8% | 443 / 513 / 512 |
| POST /valid-json, 4,097 bytes | 21,043 | 15,711 | 12,564 | −40.3% | 617 / 818 / 1,028 |

| workerd main-thread CPU per request, µs | Hono JS | Rust only | Hybrid |
| --- | ---: | ---: | ---: |
| /health | 16.61 | 18.32 | 19.91 |
| /api/42 | 17.23 | 19.27 | 19.79 |
| /size | 33.06 | 37.81 | 38.25 |
| /valid-json | 45.31 | 61.32 | 77.19 |

[Hono JS](hono.js) uses Hono 5.0.3, TextDecoder, and JSON.parse. All three implementations share a bounded body reader. Akashi also encodes the URL components and headers and copies request and response bytes across the Wasm boundary. The comparison uses successful inputs because the implementations differ in their URL, header, and JSON rejection rules.

The two Akashi builds share routing, the JS adapter, rustc options, and the request ABI. The Rust-only build compiles all four JSON functions with rustc. The hybrid imports them from a Rattle-generated module. The first three routes never call these functions, so their timing differences do not isolate MIR performance.

The JSON case uses an array of 2,048 single-digit numbers to stress state transitions. Hybrid throughput was 20% lower than the Rust-only build. Other payload shapes need separate measurements.

## Dispatch without HTTP

The [Node.js test](dispatch.js) keeps input bytes in Wasm memory and calls dispatch repeatedly. This includes routing and serialization but excludes HTTP and JS copies. Both builds averaged about 0.08 to 0.12 µs on the simple routes. For the numeric array, the median of five batch averages was 34.04 µs for the hybrid and 17.12 µs for Rust alone. This measures the combined effect of module boundaries and code generation. It cannot isolate the cost of a single cross-module call. The Node.js and workerd timings are independent measurements.

## Memory

| Local workerd process, MiB | Hono JS | Rust only | Hybrid |
| --- | ---: | ---: | ---: |
| RSS after startup | 56.98 | 58.46 | 58.04 |
| Peak RSS | 173.54 | 169.93 | 168.30 |
| Final private clean + dirty | 170.59 | 166.99 | 165.35 |

Linux procfs measures the entire workerd process, excluding the Go client. The readings include V8, shared pages, and the effects of garbage collection. The 5.2 MiB peak difference cannot establish per-request or per-isolate savings. Main-thread CPU comes from /proc/PID/schedstat. It excludes background threads and cannot predict Cloudflare billing.

Reducing the example stack from 1 MiB to 128 KiB brought initial Wasm memory from 17 pages to three (192 KiB). Both Akashi builds grew to four pages after the dispatch cases and six pages (384 KiB) after a 64 KiB body. Capacity stayed at six pages for 10,000 more calls with that input. Capacity does not measure live allocations. Retest stack space before adding deeper recursion or new handlers. The scalar grammar and status modules use no linear memory.

## Reproduce

Check out `776267e` for the earlier two-module build. The current command also measures a linked Worker. The reference runs used x86-64 Linux, Ryzen AI MAX+ 395, workerd 2026-12-16, Node.js 26.13.1, rustc 1.99.1, and Go 1.27.3. The load generator used local HTTP/1.1 keep-alive without TLS, CPU pinning, or the Wrangler proxy. These tests do not measure production traffic, edge latency, or cold starts.

```sh
npm run bench
# Run a smaller sample to check the tools.
ROUNDS=1 COUNT=1000 CLIENTS=4 npm run bench
```

Install the [Worker prerequisites](../README.md#akashi-worker), Go, and Linux procfs. Set GO to select a Go executable. The [runner](run.py) and [client](load.go) write build/http.json. The Node.js test writes build/dispatch.json. See the [three HTTP rounds](results/http.json) and [five dispatch batches](results/dispatch.json) for the recorded data.
