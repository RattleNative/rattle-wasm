# Direct Rattle responses on Workers

This experimental Worker calls [Akashi's lookup](https://github.com/relationalproof/akashi/blob/74d79b03fa2d20912eece099c9df1e67c092145b/src/router.rt) and writes the entire JSON response in Rattle. It uses one 64 KiB Wasm page, no imports, and no Rust toolchain. The [original Worker](../router/README.md) returns the same status, content type, and body using `Response.json()`. Both share the route table and GET policy.

## Run

Follow the [SDK setup](../../README.md#quick-start) and set `AKASHI` if the checkout is outside `../hono`. From the repository root, run the following commands.

```sh
npm run test:response
npm run bundle:response
npm run dev:response
```

In a second terminal, run `curl -i 'http://localhost:8787/users/a%2Fb?ignore=1'`. The body is `{"id":7,"capture":"a%2Fb"}`. A missing path returns 404. Methods other than GET return 405 with `Allow: GET`. A pathname longer than 8,192 characters returns 414.

[The build](../../tools/response.sh) stages unchanged copies of Akashi's parser and router modules alongside [reply.rt](reply.rt). The SDK compiles the reachable functions and runs Binaryen. The resulting `build/response.wasm` exports `memory`, `__input_base`, and `akashi::reply::respond`. The [Wrangler configuration](../../wrangler.response.jsonc) is separate from the original router and the Rust compatibility Worker. The bundle command performs a local dry run.

## Calling convention

The host calls `respond(result, routes, path, out)` with four i32 addresses. The [shared adapter](../router/router.js) prepares the first three addresses using the [router layout](../router/README.md#memory-abi). Input and output buffers must be disjoint. Only pass valid Rattle descriptors and UTF-8 input. The output descriptor contains a little-endian u64 pointer and capacity in bytes. The function writes three little-endian u64 values at the result address.

| Offset | Value | Meaning |
| ---: | --- | --- |
| 0 | Status | 200 for a hit, 404 for a miss, 507 for insufficient output space |
| 8 | Media type | 0 for no body, 1 for JSON |
| 16 | Length | Number of initialized body bytes to expose |

The [Fetch adapter](response.js) reserves the last 8,232 bytes for output and the preceding 16 bytes for its descriptor. It requires at least 8,192 bytes of path space after the route table. A canonical HTTP pathname retains percent encoding. A hit adds 20 JSON framing bytes and up to 16 decimal digits for the handler ID. Direct callers can supply controls, quotes, or backslashes that expand during escaping. A short buffer can contain a partial write, but the reply reports zero length and exposes none of it.

The Rattle writer scans complete eight-byte blocks for bytes that require JSON escapes, then handles the remainder one byte at a time. It bulk-copies plain UTF-8 runs. The host constructs a fresh Fetch response synchronously from the initialized byte range. Each response keeps its own snapshot when the next request reuses memory.

The ABI covers bounded JSON bodies and empty responses. General Akashi headers, dynamic strings, and streaming are outside its scope. Use the [compatibility Worker](../../README.md#akashi-worker) to exercise the full example service.

## Verification

[Tests](../../test/response.test.js) compare native x86-64 Rattle, Wasm, and JavaScript output. They cover ASCII escapes, UTF-8 crossing block boundaries, large IDs, output exhaustion, indexed routing, and concurrent requests in local workerd. See the [measurements](../../bench/response.md) before choosing between the two implementations.
