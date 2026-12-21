#!/usr/bin/env bash
# Build a test-only native oracle. Keep Akashi's Rattle dialect, contracts,
# SIMD and all function bodies. Expose the four private functions for tests.
set -eo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
out="$root/build/native"
mkdir -p "$out"
akashi=${AKASHI:-$root/../hono}
src="$akashi/src"
cp "$src"/*.rt "$out/"
cp "$root/worker/routes.rt" "$root/examples/response/reply.rt" "$root/examples/json/batch.rt" "$out/"
sed -E -i 's/^fn (advance|string_step|marker|space)\(/pub(crate) fn \1(/' "$out/grammar.rt"
{
    cat "$src/lib.rt"
    printf '\nmod batch;\nmod scan { pub use crate::body::valid_json; }\nmod reply;\nmod routes;\nfn service() -> Service {\n'
    sed -n '/let mut app = App::new();/,/serve_workers(\&app.compile(), 2)/{ /serve_workers/!p; }' "$akashi/examples/hello/src/main.rt"
    printf '    routes::register(&mut app);\n    app.compile()\n}\n'
    cat "$root/test/native.rt"
} >"$out/main.rt"
bash "$root/tools/link-oracle.sh" "$out" akashi
