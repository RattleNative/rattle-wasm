# rattle-wasm

[![Latest tag](https://img.shields.io/github/v/tag/RattleNative/rattle-wasm?include_prereleases&sort=semver)](https://github.com/RattleNative/rattle-wasm/tags)
[![Stage](https://img.shields.io/badge/stage-proof%20of%20concept-8b5cf6)](#scope)
[![WebAssembly](https://img.shields.io/badge/target-WebAssembly-654ff0?logo=webassembly&logoColor=white)](#quick-start)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?logo=cloudflare&logoColor=white)](#standalone-workers)
[![Tests](https://img.shields.io/badge/tests-native%20vs%20Wasm-0f766e)](#testing)
[![Benchmarks](https://img.shields.io/badge/benchmarks-Hono%20%7C%20Wasm-b45309)](bench/README.md)
[![License](https://img.shields.io/badge/license-Apache--2.0-2563eb)](LICENSE)

Compile selected [Rattle](https://github.com/relationalproof/rattle) functions to WebAssembly. The standalone SDK uses Rattle's frontend, a [backend written in Rattle](backend/main.rt), WABT, and an optional Binaryen optimization pass. Four [standalone examples](examples/README.md) cover pagination, word counts, grayscale conversion, and streamed RGBA summaries. Six [Akashi](https://github.com/relationalproof/akashi) examples run on Cloudflare Workers. The [router](#direct-router-worker), [JSON writer](examples/response/README.md), [JSON validator](examples/json/README.md), [event processor](examples/events/README.md), and [reports Worker](examples/reports/README.md) run directly from MIR. The [fuller application](#akashi-worker) uses a Rust compatibility layer.

The [Rason Direct Worker](examples/rason/README.md) uses an optional scratch arena. The [three-way parser comparison](bench/parsers.md) measures its CPU and memory costs against both Akashi report scanners.

See [Cloudflare Workers runtime considerations](WORKERS.md) for module loading, request isolation, memory limits, and production measurements.

## Quick start

Build on x86-64 Linux with Bash, GNU coreutils, Node.js, npm, and a [bootstrapped Rattle checkout](https://github.com/relationalproof/rattle/blob/5584ef617bb750a2ec46247d2822e75f1314264c/rattle/README.md#building-from-source). Set `RATTLE` to the directory containing `build/rattle`, `build/stage5`, and `bootstrap/steps.sh`. The default is `../rattle/rattle`.

```sh
npm ci
npm run sdk
npm run test:core
build/sdk/rattle-wasm examples/status/src/lib.rt status build/status.wasm classify
```

Run the [status example](examples/status/src/lib.rt) with Node.js.

```sh
node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
const mod = new WebAssembly.Module(readFileSync("build/status.wasm"));
const classify = new WebAssembly.Instance(mod).exports["status::classify"];
console.log([200, 404, 503].map(classify)); // [1, 0, 2]
JS
```

```text
rattle-wasm [--optimize] [--memory|--compact|--arena|--arena-small] ROOT.rt CRATE OUTPUT.wasm ITEM [ITEM...]
```

The arguments are the crate root, crate name, output path, and one or more item paths. Use `module::function` for nested items. Export names include the crate prefix. The compiler leaves the corresponding `.mir` and `.wat` beside the output.

Place `--optimize` first to run Binaryen on the assembled module. This adds build time and can reduce both module size and lookup time. The retained WAT shows the backend output before this step. The direct router enables it by default. The word counter and RGBA summary also enable Binaryen. Pagination and grayscale use the backend output directly.

[SDK setup](tools/setup.sh) packages the frontend, core, std, alloc, and arena MIR, core and std interfaces, MIR backend, WABT, and Binaryen in `build/sdk/`. Copy the whole directory to a compatible Linux host with Bash, GNU tools, and Node.js. Running the SDK requires no Rattle checkout, node_modules, Akashi, Rust, or Bazel. Set `RATTLE_WASM_SDK` to reuse an existing SDK with [the wrapper](tools/rt2wasm.sh). Run `npm run sdk` again after switching Rattle versions.

## Scope

This repository maintains the Wasm backend, SDK packaging, Worker adapter, and tests independently of the Rattle frontend. The frontend and backend must agree on Rattle's internal MIR format. Only use trusted input from the same compiler build. We tested Rattle checkout `5584ef6` with compiler ID `178810e5606b0129`, Node.js 26.13.1, rustc 1.99.1, and Wrangler 4.176.0.

The scalar backend supports `bool`, `u8`, `u16`, and `u32` as Wasm i32 values. Use 0 or 1 for booleans. Narrow parameters keep the low bits. The backend lowers comparisons, unsigned arithmetic including division and remainder, selected bit operations, casts, branches, blocks, loops, and direct calls within a crate. It follows reachable functions and rejects unsupported operations. Strict arithmetic assumes the source's overflow obligations hold. Wasm addition, subtraction, and multiplication wrap. Division or remainder by zero traps.

Use [the memory ABI](examples/router/README.md#memory-abi) for functions that work with slices or return multiple fields. The public ABI passes addresses. Internally, the compiler keeps scalars in Wasm locals and passes eligible aggregates of up to six aligned 64-bit words as multiple Wasm values. It can also keep byte arrays of length 1, 2, 4, or 8 in a single word, read little-endian unsigned integers, and lower overlapping and nonoverlapping byte copies to `memory.copy`. A call to `core::panicking::abort` traps without printing a native diagnostic. Other layouts and addressable storage still use linear memory. Within a straight-line sequence, the backend reuses proven unsigned bounds to skip redundant masks and wasm32 pointer checks. Wasm still checks the memory access itself.

The memory backend also supports repeated byte arrays, strict unsigned shifts, alignment queries, and counting set bits or trailing zeros in a u64. Its byte SIMD subset covers 16, 32, and 64 lanes with array conversion, splat, bitwise operations, wrapping byte addition and subtraction, signed and unsigned byte comparisons, and bitmask extraction. For `u32x4`, it supports array conversion, splat, bitwise AND, wrapping addition and multiplication, logical right shifts with independent counts, and wrapping sum reduction. Equal-size supported vectors can also be reinterpreted without changing their bits. The compiler keeps these vectors, their masks, and matching byte arrays in one to four Wasm `v128` locals. Calls can pass and return those values directly. The external ABI still uses addresses. Modules that use this lowering require a runtime with Wasm SIMD support.

**Proof boundary.** The MIR emitted by `rattle mir` has no attached proof. Rattle's [backend theorem](https://github.com/relationalproof/rattle/blob/5584ef617bb750a2ec46247d2822e75f1314264c/rattle/compiler/backend/refinement/README.md) covers its x86-64 Linux model. It does not cover this backend, the Rust compatibility build, or the JavaScript ABI. The status example has separate source contracts and an [AnTT proof script](examples/status/proofs/Lib.antt).

## Standalone Workers

Run the [four independent examples](examples/README.md) with the SDK and project npm dependencies. Each Worker has its own Wrangler configuration. They require no Akashi checkout or Rust compiler.

```sh
npm run test:examples:wasm
npm run bundle:examples
npm run dev:example -- words
```

In a second terminal, run `printf 'hello world\n' | curl --data-binary @- http://localhost:8787/`. The Worker returns `{"lines":1,"words":2,"bytes":12}`. Substitute `pagination` or `grayscale` in the dev command for the [scalar GET](examples/README.md#pagination) or [binary POST](examples/README.md#grayscale) Worker.

Use `npm run dev:example -- rgba` for a [streaming RGBA summary](examples/README.md#streaming-rgba-summary). The [shared reader](worker/windows.js) also handles text and JSON Lines. The [deployed RGBA trial](bench/staging/pixels.md) found 31.4% lower weighted mean CPU for SIMD than scalar Wasm on 1 MiB uploads. The [local study](bench/pixels.md) isolates the stream and kernel costs. The [deployed CPU and memory comparison](bench/staging/runtime.md) covers all three workloads before the RGBA SIMD change.

The [grouped stats Worker](examples/groups/README.md) expands `event_schema!` into a single pass for up to 16 overlapping measurement ranges. For 8–16 evenly spaced cumulative thresholds starting at zero, [automatic binning](examples/groups/README.md#automatic-cumulative-thresholds) updates at most one bin per row. The [scaling study](bench/groups/README.md) compares one parsing pass against repeated Wasm scans and JavaScript. The optional [Wasm JSON encoder](bench/groups/output.md) reduces JavaScript heap allocation for grouped responses. For producers with predictable key order, try the [ordered matching hint](examples/groups/README.md#try-ordered-field-matching). For compact three-field JSONL with varying key orders, [generate SIMD checks](examples/groups/README.md#generate-simd-field-checks) from a cumulative report.

The [typed producer and Worker](examples/groups/README.md#serve-three-input-formats) build from the same Rattle schema. Each route accepts JSONL, streaming gzip, and versioned compact records. See the [small-batch comparison](bench/groups/sizes.md) and the [independent Worker results](bench/groups/large.md). At 32,768 rows, Hono JS used 5.19× the sampled mean Worker CPU of Wasm on identical JSONL and 11.93× the CPU of compact Wasm.

The [edge application example](examples/edge/README.md) adds tenant routing, payment webhook projection, and regional cache analytics. The [four-Worker comparison](bench/edge/README.md) found little latency benefit for small requests. For 16,384 cache events, JS used 2.24× the sampled mean Worker CPU of Wasm on identical JSONL and 2.25× on identical compact inputs.

The [same-origin comparison](bench/edge/shared.md) rotates four implementations across the same connections. On 16,384 analytics events, Hono JS used 4.63× the sampled mean Worker CPU of fused SIMD with keys in declaration order and 3.60× with all six orders in rotation. Client latency showed no consistent improvement. The [earlier trial](bench/edge/fast.md) measured each implementation on a separate Worker.

The [distribution Worker](examples/distribution/README.md) computes summary statistics and a histogram together for latency and RGBA streams. The [comparison](bench/distribution/README.md) measures one scan against two scans of the same Wasm input and one JavaScript scan.

The [fused Worker](examples/fused/README.md) combines the latency, word count, and RGBA routes on one 64 KiB Wasm page. The [Cloudflare comparison](bench/staging/fusion.md) found a lower fixed memory allocation and mixed CPU results.

The optional [streaming word counter](examples/README.md#streaming-word-count) handles uploads larger than the Wasm page. In [local workerd](bench/scan.md), Hono used 2.88 to 4.33 times as much main-thread CPU on four large text inputs.

The [SIMD word counter](bench/blocks.md) processed 16 KiB 13.15× faster than the previous scalar Wasm build in Node.js. In local workerd, the same input used 15.7% less main-thread CPU time per request than the previous Worker.

## Direct router Worker

The [memory backend](backend/memory.rt) supports a subset of MIR with slices, aggregate layouts, enum tags, statically resolved trait calls, and byte comparisons. Pass `--compact` (one initial page) or `--memory` (two initial pages) before the crate root to select the [address-based ABI](examples/router/README.md#memory-abi). This preserves 64-bit Rattle layouts in wasm32 linear memory. The [scratch profiles](examples/rason/README.md#scratch-allocation) support per-call allocation. Use `--arena` for three pages or `--arena-small` for two pages. The default scalar ABI is unchanged.

With [Akashi](https://github.com/relationalproof/akashi/tree/5b0e0112a2b2deefc75f1ce04a6750d537b19376) at `../hono` or `$AKASHI`, run the following after SDK setup.

```sh
npm run build:router
npm run bundle:router
npm run dev:router
```

The [example](examples/router/README.md) compiles the original `router::lookup` and its dependencies to one import-free Wasm module. It needs no Rust compiler. The Worker exposes the handler ID and raw capture for four GET routes. JavaScript handles HTTP and JSON output. Full applications still need additional support such as allocation, more core and std operations, and indirect calls.

In [paired benchmarks](bench/backend.md), prepared Akashi lookup ran 15–23× faster than the earlier backend. Local HTTP throughput improved 5–12% on four routes. Hono TrieRouter still led the indexed Worker on 256 routes, and Hono used less peak process memory in both suites.

### Direct Rattle responses

The [response example](examples/response/README.md) compiles the lookup and JSON writer into one import-free module. The Rattle function returns the status, media type, and length of a bounded response. JavaScript converts it to a Fetch response. Use `npm run dev:response` to try it locally. See the [HTTP comparison](bench/response.md) for the tradeoffs.

## Direct JSON validation Worker

The [validator](examples/json/README.md) uses SIMD to locate structural characters, skip ordinary string content, and validate numeric arrays with or without whitespace. It reuses Akashi's grammar transitions for nested objects, arrays, and escaped strings. It handles one document or a batch of JSON Lines in one call using a single 64 KiB Wasm page. It requires the SDK and Akashi. Run `npm run dev:json` and send up to 32,728 bytes per request.

```sh
curl -i --data-binary '{"ok":true}' http://localhost:8787/valid-json
printf '%s\n' 'true' '[01]' '{}' | curl -i --data-binary @- http://localhost:8787/batch
```

The batch returns `{"records":3,"valid":2,"firstInvalid":2}`. See the [performance study](bench/json/README.md) for comparisons against Akashi, Hono, and plain JS, including nested sensor data and escaped UTF-8.

## Field selection and event aggregation

The [event Worker](examples/events/README.md) selects raw JSON fields and aggregates streaming JSON Lines in a single 64 KiB Wasm page. A [specialized matcher](examples/events/schema.rt) validates flat events and sums eligible readings in one pass, with the SIMD scanner as a fallback. The 32,456-byte limit applies per line on `/events` and per document on `/field`. It checks the entire document even when the requested field appears first. Run `npm run dev:events` with the same SDK and Akashi setup as the validator.

```sh
curl -i 'http://localhost:8787/field?key=id' --data-binary '{"id":18446744073709551616}'
printf '%s\n' '{"ok":true,"value":42}' '{"ok":false,"value":5}' | curl -i --data-binary @- http://localhost:8787/events
```

The first response preserves the integer exactly. The second returns `{"records":2,"matched":1,"sum":42}`. See the [API contract](examples/events/README.md#api-contract), [hand-written matcher results on Cloudflare and local workerd](bench/events/schema.md), and [staging instructions](bench/staging/README.md#run-another-comparison).

## Compile-time JSON Lines reports

The [reports Worker](examples/reports/README.md) shares one Wasm page across seven report routes. Combine root-field predicates with `&&` and choose `count`, `sum`, `min`, `max`, or `stats`. For example, `POST /http/latency` computes all four statistics for successful uncached requests in one scan.

```rust
#![dialect(Rattle)]

crate::event_schema!(b"cached" == false && b"status" in 200..=299, stats b"duration_ms");
```

Run `npm run dev:reports` with the same Akashi setup. See [how to add a route](examples/reports/README.md#add-a-report) and the Cloudflare comparisons against Hono for [flat records](bench/events/stats.md) and [nested records](bench/events/nested.md).

## Akashi Worker

Set `AKASHI` to a checkout of [Akashi](https://github.com/relationalproof/akashi/tree/5b0e0112a2b2deefc75f1ce04a6750d537b19376) or use the default `../hono`. Building the Worker also requires Python 3, rustc, and the Wasm Rust standard library. The build checks `RUSTC`, then `~/.cargo/bin/rustc`, then PATH.

```sh
rustup target add wasm32-unknown-unknown
npm run build
npm run bundle
npm run dev
```

Try the [hello routes](https://github.com/relationalproof/akashi/blob/5b0e0112a2b2deefc75f1ce04a6750d537b19376/examples/hello/src/main.rt) and [two additional handlers](worker/routes.rt) in another terminal.

```sh
curl -i http://localhost:8787/health
curl -i 'http://localhost:8787/api/42?tab=info'
curl -i --data-binary 'abc' http://localhost:8787/size
curl -i -d '{"a":1.2e-1}' http://localhost:8787/valid-json
curl -i -H 'X-Trace: demo' 'http://localhost:8787/info/42?q=A+B%26C'
```

The responses contain `ok`, `{"id":"42"}`, `3`, `valid`, and `{"id":"42","q":"A B&C"}`, respectively. The last route also returns `X-Trace: demo`. Posting `[01]` to `/valid-json` returns 400.

The [Worker](worker/index.js) loads a single linked module using [Wrangler's Wasm support](https://developers.cloudflare.com/workers/wrangler/bundling/).

| Build artifact | Responsibilities |
| --- | --- |
| `grammar.wasm` | Rattle MIR from unmodified Akashi sources. Exports four JSON state transitions, with no imports or linear memory. |
| `akashi.wasm` | The [Rust compatibility build](tools/build.py) handles routing, middleware, query strings, and responses. It imports the four grammar functions. |
| `linked.wasm` | Binaryen resolves the imports and optimizes across both modules. This is the only Wasm file in the deployed bundle. |

[Local workerd tests](bench/fetch.md) measured 33–41% higher throughput for a numeric JSON array than the earlier two-module Worker. Hono JS remained faster across the four workloads. Peak process memory varied with scheduling.

The compatibility build edits generated copies under `build/compat/`. It removes contracts, ghost declarations, and Model implementations, and retains Akashi's eight-byte and scalar JSON scanning paths. Checksums guard the four source files with custom rewrites. This approach is specific to Akashi. A full Rattle application still requires more backend support.

The [Fetch adapter](worker/fetch.js) calls the Wasm application, which uses `Service::request_parts` directly. Fetch handles transport, so the adapter needs no listener, threads, or WASI. The service builds its route table once per application instance.

1. Read the bounded request body before accessing shared Wasm buffers.
2. Call [prepare](worker/abi.rs), encode the path, raw query, and CRLF-delimited headers directly into Wasm, and copy the body. The path retains percent encoding.
3. Call `dispatch` synchronously. Its result points to three little-endian u32 values for status, header size, and body size, followed by NUL-delimited header pairs and the UTF-8 body. Reacquire memory after growth and copy the response. Discard the application instance on a trap.

The example supports GET, POST, PUT, DELETE, and OPTIONS. Other methods return 405. Limits are 8 KiB for path plus query, 32 KiB for headers, 64 KiB for the body, 128 KiB for the stack, and 16 MiB for linear memory. Fetch may combine headers or normalize URLs. Streaming responses, asynchronous handlers, Workers bindings, and OS-dependent middleware are outside the example's scope.

`npm run bundle` performs a local dry run and writes the bundle to `dist/`. Review the account and [Worker name](wrangler.jsonc) before publishing with `npm run deploy`.

## Testing

| Command | Coverage |
| --- | --- |
| `npm run test:core` | All 65,536 u16 inputs in both ABIs, slice traversal and comparison, pointer checks, SDK relocation, compiler mismatch, and output preservation on errors. |
| `npm run test:rason` | [Rason Direct and both Akashi report scanners](examples/rason/README.md) with local workerd tests. Requires Rason and Akashi. |
| `npm run bench:rason` | [Rason batch experiments](bench/rason.md) with isolated header and integer-array changes. Use `npm run bench:rason:http` for workerd CPU and memory. |
| `npm run bench:rason:mixed` | [Two-page Rason and signed decimal scans](bench/mixed.md). Use `npm run bench:rason:mixed:http` to compare with Hono in workerd. |
| `npm run bench:hybrid:http` | [One-page hybrid reports](bench/hybrid.md) against Akashi, Rason Mixed, and Hono. Use `npm run bench:hybrid` for Node call measurements. |
| `npm run test:examples:wasm` | Standalone Workers in workerd, plus agreement across the two memory profiles. |
| `npm run test:examples` | Adds native Rattle comparisons for all four examples. Requires the Rattle build tree. |
| `npm run bench:lowering` | [Compare address checks and multi-value returns](bench/lowering.md) across reports, routing, and three standalone examples. Requires Akashi and Git history containing `f569cd3`. |
| `npm run bench:lowering:http` | [Compare both Wasm backends and Hono JS in local workerd](bench/lowering.md#local-http). Also requires Python 3 and Linux procfs. |
| `npm run bench:backend` | [Paired comparison with the earlier backend](bench/backend.md) using identical MIR and JS. Requires Akashi and Git history containing `ba63840`. |
| `npm run bundle:words:stream` | Build and dry-run the [streaming word counter](examples/README.md#streaming-word-count). |
| `npm run bench:numeric:http` | [Compare both Hybrid scanners and Hono on mixed numeric arrays](bench/numeric.md). Use `npm run bench:numeric` for synchronous calls. Requires Akashi and Git history containing `51050fd`. |
| `npm run bench:scan:http` | [Compare readers and scanning kernels](bench/scan.md) in local workerd. Use `npm run bench:scan` for synchronous calls. Requires Akashi and Git history containing `1061338` and `d27df74`. |
| `npm run bench:blocks` | [Compare SIMD and scalar loops with and without Binaryen](bench/blocks.md). Requires Akashi and Git history containing `9d1508f`. |
| `npm run bench:blocks:http` | [Measure word count, grayscale, and reports against Hono JS](bench/blocks.md#local-http). Also requires Python 3 and Linux procfs. |
| `npm run bench:examples` | [Warmed JS and Wasm kernel timings](bench/backend.md#paired-nodejs-measurements) for pagination, words, and grayscale. |
| `npm run test:router` | Direct lookup vs. native Rattle on 201 paths, adapter limits, and workerd requests. Requires the Rattle build tree and Akashi. |
| `npm run test:response` | [Rattle JSON replies](test/response.test.js), native agreement, output limits, and workerd concurrency. Also runs as part of `test:router`. |
| `npm run bench:response` | [Synchronous stages and HTTP](bench/response.md) with Hono, JS serialization, and Rattle serialization. Requires Go and Linux procfs. |
| `npm run test:worker` | [Native Rattle comparison](test/native.rt) of 131,584 input combinations and eight HTTP responses, plus [Worker tests](test/worker.test.js) for headers, UTF-8, JSON, concurrency, and request limits. Requires the Rattle build tree and Akashi. |
| `npm run test:json` | [Document and batch validation](test/json.test.js) against native Rattle, two Wasm memory profiles, and workerd. Requires the Rattle build tree and Akashi. |
| `npm run bench:json` | [Validation performance](bench/json/README.md) against Akashi, Hono, and plain JavaScript. Requires Akashi, Python 3, Go, and Linux procfs. |
| `npm run test:events` | [Field selection and native comparison](test/events.test.js), [streaming reductions and workerd](test/reports.test.js). Requires the Rattle build tree and Akashi. |
| `npm run bundle:fused` | Build the [one-page three-route Worker](examples/fused/README.md) and perform a Wrangler dry run. Use `npm run test:fused` to exercise the shared instance. |
| `npm run bundle:groups` | Dry-run the [grouped latency Worker](examples/groups/README.md). Use `npm run test:groups` to verify the declarations and controls. |
| `npm run bench:groups` | Compare [2, 4, 8, and 16 ranges](bench/groups/README.md) locally. Requires Akashi, Linux procfs, and Python 3.9+. |
| `npm run test:groups:sdk` | Build the [TypeScript producers](examples/groups/README.md#serve-three-input-formats), check types, and exercise both reports and all three input formats. |
| `npm run bundle:groups:sdk` | Dry-run the two-route Worker with the generated compact decoders. |
| `npm run bundle:edge` | Dry-run the [gateway, webhook, and analytics Worker](examples/edge/README.md). Run `npm run test:edge` for its tests. |
| `npm run bundle:edge:stage` | Build [four edge controls](bench/staging/README.md#compare-three-edge-operations) to compare runtimes and wire formats. |
| `npm run bundle:edge:vector` | Dry-run the SIMD analytics Worker with the original JS response path. See the [identical JSON results](bench/edge/shared.md). |
| `npm run bundle:edge:fast` | Dry-run the [SIMD and fused edge Worker](examples/edge/README.md#try-the-simd-and-fused-worker). Run `npm run bench:edge:kernel` to measure the JSON parser. |
| `npm run bundle:edge:shared:stage` | Build the [single-origin comparison](bench/staging/README.md#rotate-four-edge-implementations-on-one-origin). Replay the results with `node bench/groups/format-report.js --edge-shared` and `node bench/edge/local-report.js`. |
| `npm run bundle:edge:fast:stage` | Build the [four independent JSON controls](bench/staging/README.md#compare-the-edge-implementations-on-identical-json). |
| `npm run bundle:groups:stage` | Build and dry-run the [grouped stats trial](bench/staging/README.md#compare-grouped-statistics). Requires Akashi and cf. |
| `npm run bundle:groups:output` | Dry-run the [Wasm JSON output Worker](examples/groups/README.md#try-wasm-json-output). |
| `npm run bench:groups:output` | Measure [V8 allocation and workerd CPU](bench/groups/output.md). Requires Akashi, Node.js with `total_allocated_bytes`, Linux procfs, and Python 3.9+. |
| `npm run bundle:groups:output:stage` | Build and dry-run the [four grouped output variants](bench/staging/README.md#compare-grouped-output). Requires Akashi and cf. |
| `npm run bench:groups:reuse` | Measure [overlapping grouped uploads](bench/groups/reuse.md) in local workerd. Requires Akashi, Linux procfs, and Python 3.9+. |
| `npm run bundle:groups:reuse:stage` | Build and dry-run the [buffer reuse comparison](bench/staging/README.md#compare-grouped-buffer-reuse). Requires Akashi and cf. |
| `npm run bench:groups:phases` | Compare [six request stages](bench/groups/phases.md) on one local workerd connection. Requires Akashi, Linux procfs, and Python 3.9+. |
| `npm run bundle:groups:phases:stage` | Dry-run the [single-origin diagnostic Worker](bench/staging/README.md#measure-grouped-request-stages-on-one-origin). Requires Akashi and cf. |
| `npm run bundle:groups:formats:stage` | Compare [producer-to-response costs for JSONL, gzip, and compact records](bench/groups/formats.md) on one origin. Requires Akashi and cf. |
| `npm run bundle:groups:sizes:stage` | Dry-run the [small-batch comparison](bench/staging/README.md#measure-small-batches-with-the-generated-sdk) with the generated producer and Worker. Requires Akashi and cf. |
| `npm run bundle:groups:large:stage` | Dry-run [four independent Workers](bench/staging/README.md#isolate-the-generated-sdk-formats) for the large-batch SDK benchmark. Requires Akashi and cf. |
| `npm run bundle:groups:shared:stage` | Measure [single-origin latency, Worker CPU, and JS-to-Wasm boundary costs](bench/groups/shared.md). Requires Akashi and cf. |
| `npm run bundle:groups:generated:stage` | Compare [generated SIMD, handwritten SIMD, ordered matching, and Hono JS](bench/groups/generated.md) on identical JSONL. Requires Akashi and cf. |
| `npm run bundle:groups:lines:stage` | Compare [SIMD JSONL scanning with Akashi and Rason](bench/groups/lines.md) on the same input as Hono JS. Use `npm run test:groups:lines` for both parsers. Staging also requires cf. |
| `npm run bundle:groups:histogram:stage` | Dry-run the [duration histogram comparison](bench/groups/histogram.md) against lookahead and two Hono JS controls. Use `npm run bench:groups:histogram:kernel` to measure the local kernel and input copy. |
| `npm run bundle:groups:pool:stage` | Compare [adaptive read pools](bench/groups/pool.md) with sized and single-slot reads under forced overlap and on four Workers. Requires Akashi and cf. |
| `npm run bundle:groups:runtime:stage` | Compare [upload buffer reuse, GC, CPU, and isolate memory](bench/groups/runtime.md) across four independent Hono Workers. Requires Akashi and cf. |
| `npm run bundle:groups:lookahead:stage` | Compare [three binary decoders on one Worker](bench/groups/compact.md). Run `npm run bench:groups:compact:kernel` for the local decoder benchmark. |
| `npm run bundle:groups:wire:stage` | Compare [JSONL, gzip, and fixed-width records](bench/groups/wire.md) plus [four-byte records with extensions](bench/groups/compact.md) on independent JS and Wasm Workers. Requires Akashi and cf. |
| `npm run bundle:groups:isolated:stage` | Build and dry-run [independent JS and Wasm Workers](bench/groups/isolated.md) for CPU, memory, GC, startup, and [upload timing](bench/groups/upload.md) comparisons. Requires Akashi and cf. |
| `npm run bench:groups:prefix:kernel` | Measure [cumulative thresholds](bench/groups/prefix.md) across four distributions with Node.js thread CPU timing. Requires Akashi. |
| `npm run bench:groups:prefix` | Compare direct and automatic Wasm updates with cumulative JavaScript in workerd. Requires Akashi, Linux procfs, and Python 3.9+. |
| `npm run bundle:groups:prefix:stage` | Dry-run the [cumulative threshold comparison](bench/staging/README.md#compare-automatic-cumulative-thresholds). Requires Akashi and cf. |
| `npm run bench:groups:ordered` | Compare [standard and ordered field matching](bench/groups/ordered.md) in workerd. Requires Akashi, Linux procfs, and Python 3.9+. |
| `npm run bench:groups:batched` | Compare [four-row SIMD decoding and cumulative bins](bench/groups/batched.md) with ordered matching in workerd. Requires Akashi, Linux procfs, and Python 3.9+. |
| `npm run bundle:groups:batched:stage` | Dry-run the [three-kernel comparison](bench/staging/README.md#compare-batched-decoding-and-cumulative-bins). Requires Akashi and cf. |
| `npm run bundle:groups:ordered:stage` | Dry-run the [ordered matching comparison](bench/staging/README.md#compare-ordered-field-matching). Requires Akashi and cf. |
| `npm run bundle:distribution` | Dry-run the [one-pass reports](examples/distribution/README.md). Use `npm run test:distribution` to check both builds. |
| `npm run bench:distribution` | Compare [one and two passes](bench/distribution/README.md) with Hono JS. Add `-- --varied` for nested rows and mixed pixels. Requires Akashi, Linux procfs, and Python 3.9+. |
| `npm run bundle:distribution:stage` | Build and dry-run the [three staged variants](bench/staging/README.md#compare-distribution-kernels). Requires Akashi and cf. |
| `npm run bundle:byob` | Build and dry-run the [Worker BYOB capability probe](bench/byob/README.md). Requires Akashi and cf. |
| `npm run bench:copies` | Measure [JS-to-Wasm copies](bench/byob/README.md#local-http-cost) in Node.js and workerd. Requires Akashi, Linux procfs, and Python 3.9+. |
| `npm run bundle:bodies` | Build and dry-run the [bounded body comparison](bench/staging/README.md#compare-bounded-body-reads). Requires Akashi and cf. |
| `npm run bench:bodies` | [Compare whole-body reads and streaming](bench/bodies.md) on JSON, text, and RGBA. Requires Akashi, Linux procfs, and Python 3.9+. |
| `npm run bundle:pixels:transport` | Build and dry-run the [Fetch and BYOB staging comparison](bench/staging/transport.md). Requires Akashi and cf. |
| `npm run bundle:pixels` | Build and dry-run the [three deployed RGBA variants](bench/staging/pixels.md). Requires Akashi, cf, and Git history containing `d8ddb0f`. |
| `npm run bundle:adaptive` | Build and dry-run [adaptive and fixed read widths](bench/staging/adaptive.md). Requires Akashi and cf. |
| `npm run bundle:handoff` | Build and dry-run the [three gated read size variants](bench/staging/handoff.md). Requires Akashi and cf. |
| `npm run bench:pixels:transport` | [Compare literal Fetch, Hono, and five reader strategies](bench/transport.md). Add `-- --sizes` to compare buffering and BYOB at eight sizes. Requires Akashi, Linux procfs, and Python 3.9+. |
| `npm run bench:pixels:stages` | [Separate stream reads, copies, calls, and SIMD computation](bench/pixels.md#streaming-and-call-costs). Requires Akashi, Linux procfs, Python 3.9+, and Node.js with thread CPU timing. |
| `npm run bench:pixels` | [Compare RGBA kernels, copies, and complete requests](bench/pixels.md). Requires Akashi, Linux procfs, Python 3.9+, and Git history containing `d8ddb0f`. |
| `npm run bench:handoff` | [Compare batched reads and JS/Wasm costs](bench/handoff.md) in local workerd. Use `npm run bench:handoff:calls` for synchronous replay. Requires Akashi. |
| `npm run bench:fusion` | Measure precompiled instance creation and mixed-route calls locally. Requires Akashi. |
| `npm run bundle:fusion` | Build both sides of the [split versus fused comparison](bench/staging/fusion.md) with the Cloudflare CLI. |
| `npm run bundle:runtime` | Build and dry-run the [three-workload comparison](bench/staging/README.md#shared-runtime-comparison). Requires the Cloudflare CLI and Akashi. |
| `npm run bundle:hybrid` | Build and dry-run the [Hono, Akashi, and Hybrid staging Workers](bench/staging/hybrid.md). Requires the Cloudflare CLI and Akashi. |
| `npm run bundle:staging` | Build two [gated staging Workers](bench/staging/README.md) and perform dry runs. Requires the Cloudflare CLI and Akashi. |
| `npm run bundle:reports` | Build the seven-rule [reports Worker](examples/reports/README.md) and run a Wrangler dry run. Requires Akashi. |
| `npm run bundle:stats` | Build and dry-run both [staging Workers for one-pass statistics](bench/events/stats.md). Requires the Cloudflare CLI and Akashi. |
| `npm run bench:boundary` | [Measure input copies, Wasm calls, and resident parsing](bench/events/boundary.md) in Node.js. Requires Akashi. |
| `npm run bench:transport` | [Compare stream framing, fixed windows, and adaptive windows](bench/events/boundary.md#local-workerd). Requires Akashi, the baseline Git commit, Python 3, and Linux procfs. |
| `npm run bundle:buffers` | Build and dry-run [two Wasm Workers with different readers](bench/events/boundary.md#cloudflare-workers). Requires Akashi, the baseline Git commit, and the Cloudflare CLI. |
| `npm run bench:nested` | [Compare nested reports with the previous matcher, general scanner, and JavaScript](bench/events/nested.md). Requires Akashi and the baseline Git commit. |
| `npm run bench:stats` | [Compare one scan, three scans, four scans, and JavaScript](bench/events/stats.md). Requires Akashi. |
| `npm run bench:reports` | [Compare specialized and generic Wasm, JavaScript, and the original matcher](bench/events/reductions.md). Requires Akashi and the baseline Git commit. |
| `npm run bench:schema` | [Compare the specialized matcher, generic scanner, JS, and input copies](bench/events/schema.md). Requires Akashi, Python 3, and Linux procfs. |
| `npm run bench:stream` | [Streaming throughput, CPU, and peak RSS](bench/events/stream.md) from 16 KiB through 32 MiB. Requires Akashi, Python 3, and Linux procfs. |
| `npm run bench:events` | [Field and aggregation performance](bench/events/README.md) against Hono and plain JavaScript. Requires Akashi, Python 3, Go, and Linux procfs. |
| `npm test` | All six suites. |
| `npm run coverage` | All suites with Node.js coverage thresholds of 100% lines and functions and at least 95% branches across the JS router, response, JSON, and event bindings, Fetch adapters, body and window readers, word and RGBA streams, byte binding, pagination binding, staging gate, and sampled CPU report. Excludes Rattle, Wasm, and code running inside workerd. |
| `npm run bench:json:paired` | Adds the earlier scanner from Git revision `29364f5` to the JSON comparison. |
| `npm run bench:lookup` | [Lookup costs and retained heap](bench/lookup/README.md) with Hono, direct MIR, and a rustc Wasm control. Requires the compatibility build prerequisites. |
| `npm run bench:large` | Rotating HTTP requests across 256 routes with both Hono routers and indexed Wasm. Requires Go and Linux procfs. |
| `npm run bench:router` | Direct Akashi and Hono routing with the same Fetch adapter. Requires Go and Linux procfs. |
| `bazel build //examples/status` | Separate source verification with Bazel 9.3.1 and the checkout at `../rattle/rattle`. |
| `npm run bench` | [Local throughput, latency, CPU, and memory](bench/fetch.md) with Go and Linux procfs. |

The native comparison exposes private functions in a test copy, keeps the original contracts and bodies, and links the baseline build with `--unproved`. The [compatibility Worker benchmark](bench/fetch.md#local-http) favors Hono JS on the measured routes. Use a representative workload before choosing a deployment architecture.

## License

[Apache License 2.0](LICENSE). External toolchains and example dependencies retain their own licenses and notices.
