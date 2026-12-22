# Running Rattle Wasm on Cloudflare Workers

The [event Worker](examples/events/worker.js) shows the intended split. JavaScript handles HTTP, async operations, and Cloudflare bindings. Rattle validates, selects, and aggregates bytes in synchronous calls over bounded windows. The public interface passes offsets into a Wasm instance's memory. Those offsets have no meaning in another instance.

## Loading and execution

Import a bundled `.wasm` file and instantiate the resulting module once at module scope. The [Wrangler Wasm guide](https://developers.cloudflare.com/workers/runtime-apis/webassembly/javascript/) describes how bundling works. Workers [restrict dynamic compilation](https://developers.cloudflare.com/workers/runtime-apis/web-standards/). Code that builds a module from a byte buffer in a Node test cannot be copied verbatim into a deployed Worker.

[Cloudflare supports Wasm SIMD](https://developers.cloudflare.com/workers/runtime-apis/webassembly/). Workers are single-threaded and WASI support is experimental. The event module has no imports. Keep outbound fetches and access to [bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/) such as KV, D1, and R2 in the adapter. If a computation needs remote data, finish the read before entering Wasm or copy out the parameters before awaiting I/O.

## Lifetime and memory

An [isolate can process multiple requests](https://developers.cloudflare.com/workers/reference/how-workers-works/) while one request awaits I/O. The runtime may later discard that isolate. Use instance memory as scratch space. Persist application state separately.

1. Read a bounded request or window into request-local storage. [The reader](worker/body.js) counts bytes even when Content-Length is missing.
2. Copy the bytes into the instance, call the export, and consume its output synchronously. Never hold a borrowed slice across an await or another call to the instance.
3. Return owned bytes or scalar results. [Field selection](examples/events/binding.js) copies its selected slice. The [compatibility application](worker/fetch.js) also reacquires views after memory growth and discards a trapped instance. The fixed-page examples rely on their modules never growing memory.

The [128 MB memory limit](https://developers.cloudflare.com/workers/platform/limits/#memory) covers the isolate's JS heap and Wasm allocations across concurrent requests. The event module uses one 64 KiB page. Its 32,456-byte limit per field-selection document or event line is an application choice. Local peak workerd RSS includes the whole process and cannot be compared directly with the isolate limit.

The [window reader](worker/windows.js) serves JSON Lines, word counts, and RGBA summaries. Each call to `readWindows(body, size, consume, options)` owns the storage across asynchronous reads. The synchronous callback receives a full window and returns the length of its accepted prefix. The reader moves the leftover bytes to the front and fills the space after them. Zero cancels the upload and returns `null`. At EOF the caller receives the final partial view, possibly empty. A byte stream can use [Cloudflare's readAtLeast](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreambyobreader/) to fill each window. Ordinary BYOB reads can stop early, so the reader accumulates those until the window fills or EOF arrives. Streams without BYOB support use a default reader. Set `byob: false` to measure that path explicitly.

The [event adapter](examples/events/stream.js) uses [BYOB reads](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreambyobreader/) into a request-local buffer of up to 32,457 bytes. A short declared length reduces the initial allocation. The [reader grows on demand](bench/events/boundary.md) and enforces the line limit on actual bytes. The extra byte distinguishes a maximum-length line ending in LF from an oversized line. Keep that buffer separate from Wasm memory. In the [BYOB probe](bench/byob/README.md), both workerd and deployed Workers transferred ordinary buffers and rejected Wasm-backed views for both read methods. The Worker processes complete lines synchronously, retains the suffix across reads, and returns 413 without partial totals on overflow. See the [streaming comparison](bench/events/stream.md) for the effect of buffering and the [scanner comparison](bench/events/schema.md) for current throughput.

## Deployment and measurement

The [specialized matcher trial](bench/events/schema.md) and [earlier generic trial](bench/staging/README.md) each verified 984 requests. Both measured lower mean CPU time than Hono on 1 MiB uploads. With specialization, client p95 increased even as Worker wall p95 decreased. Isolate memory p95 varied between trials. Keep those measurements separate from local process RSS.

The [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) checked on December 20, 2026 specify a 10 ms HTTP CPU budget on Free and a 30-second default on Paid, configurable up to 5 minutes. Network waits do not consume CPU time. The Worker bundle limit is 64 MiB uncompressed and global startup must finish within one second. Recheck the limits for the target account before a rollout.

- Run `npm run test:events` and `npm run bundle:events`. The latter performs a dry run. Inspect the total upload size, including JS and Wasm. Keep the [compatibility date](https://developers.cloudflare.com/workers/configuration/compatibility-dates/) aligned with the local benchmark and rerun tests when changing it.
- Use Node or local workerd to isolate synchronous costs. On deployed Workers, [timers advance only after I/O](https://developers.cloudflare.com/workers/runtime-apis/performance/), so subtracting two calls to `performance.now()` around a Wasm invocation can yield zero.
- For a staging comparison, use identical requests and responses. Collect CPU and wall time from [Workers invocation logs](https://developers.cloudflare.com/workers/platform/limits/#cpu-time), client-side p50 and p95, outcomes, and the reported startup time. Compare successes, invalid inputs, and large outputs separately. A higher request rate can coincide with worse p95 latency, as seen in the [event benchmarks](bench/events/README.md).
