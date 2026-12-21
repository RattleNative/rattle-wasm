# Fetch, memory, and linked Wasm

**The largest end-to-end improvement was JSON validation.** Compared with `776267e`, the linked Akashi compatibility Worker processed 33–41% more of the 4,097-byte JSON requests per second in local workerd. It led the previous Worker in all ten rounds. Hono JS remained faster on all four workloads by median throughput. The smaller direct router is a separate Worker.

## What changed

- The [build](../tools/build.py) uses Binaryen to link the Rattle grammar into the Rust compatibility module, then optimizes the combined module. This lets the optimizer inline small state transitions in the scanner. The four grammar exports remain available for [native agreement tests](../test/worker.test.js). The runtime loads one import-free module of 51,386 bytes. The two inputs totaled 60,440 bytes.
- The [Fetch adapter](../worker/fetch.js) writes the path, query, and headers directly into Wasm with one `encodeInto` call. It checks UTF-8 lengths before preparing the buffer, skips the asynchronous body reader for bodyless requests, and reuses memory views until an address or buffer changes. It snapshots the response body and discards the instance and views on a trap.
- The [direct router](../examples/router/router.js) stores the starting index and count in one integer per first segment. The [byte Workers](../examples/bytes.js) reuse borrowed views for consecutive inputs of the same size. Their output ownership rules are unchanged.

## Local HTTP

The [driver](run.py) rotated five fresh workerd processes per round. Each [client workload](load.go) used 12 connections, 2,000 warm-up requests and 20,000 measured requests per path. Each run had five rounds. The driver checked the status and body of every response. These are medians of per-round requests per second.

| Default scheduling | Previous | Current JS, two modules | Linked | Rust only | Hono JS |
| --- | ---: | ---: | ---: | ---: | ---: |
| GET /health | 50,293 | 54,687 | 51,708 | 53,320 | 55,573 |
| GET /api/42?tab=info | 48,033 | 50,229 | 45,500 | 48,350 | 53,737 |
| POST /size, 1 KiB | 25,458 | 25,643 | 25,560 | 24,963 | 29,806 |
| POST /valid-json | 11,681 | 12,797 | 16,495 | 16,087 | 20,618 |

| Separate CPU sets | Previous | Current JS, two modules | Linked | Rust only | Hono JS |
| --- | ---: | ---: | ---: | ---: | ---: |
| GET /health | 50,946 | 51,141 | 53,816 | 53,321 | 59,673 |
| GET /api/42?tab=info | 49,259 | 51,257 | 50,329 | 51,223 | 56,423 |
| POST /size, 1 KiB | 26,987 | 27,263 | 27,759 | 27,200 | 30,688 |
| POST /valid-json | 13,144 | 13,269 | 17,442 | 16,499 | 22,289 |

The previous adapter and current two-module control use identical Wasm inputs. The linked and two-module variants share the current JS adapter. Linking raised JSON throughput by 28.9% and 31.4% against that control. This includes all compiler optimizations in the linking step. The first three workloads never call the grammar. Their smaller differences varied by scheduling. In particular, throughput on `/api/42` fell 5.3% in the [default run](results/fetch-http.json) and rose 2.2% in the [separate CPU run](results/fetch-pinned-http.json) versus the previous adapter.

The JSON body contains an array of 2,048 single-digit numbers. Hono uses a native JS JSON parser. The Akashi versions use a state machine. This workload favors frequent transitions. It does not predict performance on long strings or other data shapes.

| JSON measurements | Previous | Linked | Hono JS |
| --- | ---: | ---: | ---: |
| Default p95, µs | 1,243 | 812 | 647 |
| Default main-thread CPU, µs/request | 82.88 | 58.40 | 46.26 |
| Separate CPU sets p95, µs | 928 | 720 | 544 |
| Separate CPU sets main-thread CPU, µs/request | 72.70 | 54.04 | 42.00 |

[Node.js dispatch](results/linked-dispatch.json) with prepared JSON in Wasm took 33.64 µs with two modules, 13.06 µs linked, and 17.11 µs with Rust alone. These medians exclude HTTP and JS copies. All three used three pages initially, four after the small requests, and six after a 64 KiB body. Another 10,000 dispatches stayed at six pages.

## Memory and direct routing

| Median peak workerd RSS, MiB | Previous | Linked | Hono JS |
| --- | ---: | ---: | ---: |
| Default scheduling | 170.74 | 173.62 | 173.24 |
| Separate CPU sets | 159.07 | 158.82 | 163.96 |

There was no consistent process memory saving. These numbers include the runtime and all four workloads. They cannot estimate per-isolate memory at the edge.

In the separate direct router, the estimated JS heap retained per indexed 256-route table fell from [19,580 bytes](results/optimized-lookup.json) to [9,348 bytes](results/packed-lookup.json). Both versions also use one 64 KiB Wasm page. The rotating lookup median was 110 ns before and 109 ns after. The [standalone example measurements](results/reused-views.json) include the JS bindings and an owned grayscale result.

The [workerd stage test](stages.js) rotates four successful paths over prebuilt requests. It measures synchronous main-thread CPU in batches of 4,096 calls. The [driver](stages.py) discards five warm-up batches per stage, rotates stage order, and verifies checksums. The [15 measured batches](results/stages.json) had medians of 163 ns for URL pathname extraction, 78 ns for full lookup, 60 ns for JSON stringification, 985 ns for `Response.json`, and 1,831 ns for the synchronous Fetch handler. Stages overlap and include amortized driver overhead. Do not sum them. The test omits network transfer and response body consumption.

## Reproduce

Use the [Worker prerequisites](../README.md#akashi-worker), Linux procfs, Go, and Git history containing `776267e`. The recorded system used an AMD Ryzen AI Max+ 395, Node.js 26.13.1, workerd 2026-12-16, Go 1.27.3, Rust 1.99.1, Hono 5.0.3, and Binaryen 125. Select available CPUs for your machine.

```sh
npm ci
npm run sdk
npm run build
npm run build:router
npm run build:response
ROUNDS=5 COUNT=20000 CLIENTS=12 python3 bench/run.py --app --previous
cp build/fetch-http.json build/default-http.json
WORKERD_CPUS=4-7 ROUNDS=5 COUNT=20000 CLIENTS=12 taskset -c 8-15 python3 bench/run.py --app --previous
taskset -c 6 node bench/dispatch.js
taskset -c 2 python3 bench/stages.py
taskset -c 6 npm run bench:lookup
taskset -c 6 npm run bench:examples
```

The current stage driver also measures the [Rattle response variant](response.md). Both HTTP invocations write `build/fetch-http.json`. The HTTP driver also builds the Rust control used by the dispatch test. The remaining commands write `build/{dispatch,stages,lookup,examples}.json`. All measurements are local. No deployment or production traffic is involved.
