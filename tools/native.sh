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
cp "$root/worker/routes.rt" "$out/"
sed -E -i 's/^fn (advance|string_step|marker|space)\(/pub(crate) fn \1(/' "$out/grammar.rt"
{
    cat "$src/lib.rt"
    printf '\nmod routes;\nfn service() -> Service {\n'
    sed -n '/let mut app = App::new();/,/serve_workers(\&app.compile(), 2)/{ /serve_workers/!p; }' "$akashi/examples/hello/src/main.rt"
    printf '    routes::register(&mut app);\n    app.compile()\n}\n'
    cat "$root/test/native.rt"
} >"$out/main.rt"
cd "${RATTLE:-$root/../rattle/rattle}"
lib=core,os,access,heap,global,alloc,std
flags=(--library-crates "$lib" --crate-name akashi)
build/rattle object --baseline "${flags[@]}" --output "$out/akashi.object" \
    --interface build/stage5/core.interface --codegen-interface build/stage5/core.codegen-interface \
    --interface build/stage5/std.interface --codegen-interface build/stage5/std.codegen-interface "$out/main.rt"
build/rattle link --unproved "${flags[@]}" --output "$out/oracle" \
    build/stage5/{core,os,access,heap,global,alloc,std}.object "$out/akashi.object"
