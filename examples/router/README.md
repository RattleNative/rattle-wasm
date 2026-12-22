# Akashi lookup from Rattle MIR

This Worker compiles [Akashi's lookup](https://github.com/relationalproof/akashi/blob/5b0e0112a2b2deefc75f1ce04a6750d537b19376/src/router.rt) directly. It includes the reachable slice, iterator, and comparison functions from the SDK's matching core MIR. JavaScript handles Fetch and returns the matched handler ID and raw capture as JSON. There are no Wasm imports, Rust compilation steps, or edits to Akashi.

Run the [SDK setup](../../README.md#quick-start) first. Set `AKASHI` to the Akashi checkout if it is outside `../hono`. Run these commands from the project root.

```sh
npm run build:router
npm run bundle:router
npm run dev:router
```

In another shell, try these requests.

```sh
curl http://localhost:8787/health
curl 'http://localhost:8787/users/a%2Fb?x=1'
curl http://localhost:8787/assets/css/app.css
curl http://localhost:8787/org/a/items/42
```

The last request returns `{"id":9,"capture":"a/items/42"}`. The Worker matches the URL pathname with percent encoding intact. It ignores the query string. It returns 404 for a miss, 405 for methods other than GET, and 414 for a pathname longer than 8,192 characters.

Review the account and [Worker name](../../wrangler.router.jsonc) before publishing. To deploy this example after building, run `npx wrangler deploy --config wrangler.router.jsonc`. The root `npm run deploy` targets the separate compatibility example.

## Memory ABI

The SDK command behind the build is equivalent to the following invocation with the default checkout path.

```sh
build/sdk/rattle-wasm --optimize --compact ../hono/src/lib.rt akashi build/router.wasm router::lookup
```

The [memory backend](../../backend/memory.rt) preserves the Rattle compiler's x86-64 layouts in wasm32 memory. Each exported function takes an i32 address for the result followed by one i32 address per argument. Each address points to storage for the entire value. All stored integers and pointers use little-endian byte order. The raw ABI assumes trusted callers, valid Rattle values, aligned and in-bounds storage, and valid source lifetimes. It does not validate arbitrary descriptors.

The example uses the compact profile. Both profiles reserve bytes 0–1,023 and use bytes 1,024–16,383 for static data. Internal calls pass a downward-growing stack pointer by value. Scalars and small word-aligned aggregates can cross internal calls as Wasm values. This keeps the exported address convention stable while avoiding most stack copies. The build runs Binaryen after WAT assembly.

| Option | Initial pages | Stack | Host storage | First host byte |
| --- | ---: | ---: | ---: | ---: |
| `--compact` | 1 | 16 KiB | 32 KiB | 32,768 |
| `--memory` | 2 | 48 KiB | 64 KiB | 65,536 |

The compact profile exports its first host byte as the immutable i32 global `__input_base`. The adapter supports both layouts. Host storage holds the input descriptors, result, route table, patterns, and current path. Allow 56 bytes for the result and descriptors, 48 per route, and the UTF-8 byte lengths of the prefixes, patterns, and path. The adapter rejects oversized input. Use `--memory` if the table needs more space.

Both modules declare a maximum of 256 pages. The adapter uses only the initial pages. The compiler rejects frames larger than the selected stack and limits each module to 512 function instances. Runtime stack exhaustion traps. The frontend's proofs and x86-64 backend theorem do not establish correctness of this Wasm implementation.

## Adapter layout

The [adapter](router.js) passes `lookup(result, routes, path)`. These layouts depend on the compiler version and Akashi source. Recheck the offsets and rerun `npm run test:router` after upgrading either dependency.

| Value | Size | Fields and byte offsets |
| --- | ---: | --- |
| Slice | 16 | Pointer at 0, element count at 8 |
| Route | 48 | Prefix slice at 0, kind at 16, optional pattern slice at 24, handler ID at 40 |
| Lookup result | 24 | Handler ID at 0, capture pointer at 8, byte length at 16. A zero pointer indicates a miss. |

The four kind tags are 0 for exact, 1 for a single parameter, 2 for wildcard, and 3 for a segment pattern. The first matching entry wins. The capture borrows the request bytes. The adapter decodes it synchronously before the next call reuses the input buffer. The JS interface accepts nonnegative safe integers for handler IDs.

The adapter writes ASCII paths up to 64 code units directly into the input buffer. It uses `TextEncoder.encodeInto` for longer paths or non-ASCII input and checks that the entire string fits. Result fields use two little-endian 32-bit reads to avoid allocating temporary BigInts. Handler IDs must remain within the JS safe integer range.

## Optional route index

Use `createRouter(module, entries, { indexed: true })` for large tables with many different literal first path segments. The adapter groups absolute ASCII prefixes by first segment during initialization and retains registration order within each group. A match consumes an entire literal prefix followed by a slash or the end of the path. Entries in a different group therefore cannot match. A missing key returns a miss in JS. Otherwise the original Wasm lookup receives the selected range.

Empty, relative, or non-ASCII prefixes disable filtering for the whole table. Tables with a single group also use linear lookup. The index stores each starting row and count in one integer. Eleven bits hold the count. Both initial memory profiles fit fewer than 2,048 rows. If a caller grows memory before binding a table of 2,048 or more rows, the adapter uses linear lookup. The default four-route Worker leaves the index off. The [large-table benchmark](../../bench/lookup/README.md) enables it. This adapter index is separate from Akashi's radix tree.

See [native differential tests](../../test/router.test.js), [stage timings and heap estimates](../../bench/fetch.md#memory-and-direct-routing), and [local HTTP results](../../bench/backend.md#hono-and-end-to-end-http).
