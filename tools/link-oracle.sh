#!/usr/bin/env bash
# Compile a test-only main.rt and its modules using the native baseline backend.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
out=$1
crate=$2
cd "${RATTLE:-$root/../rattle/rattle}"
lib=core,os,access,heap,global,alloc,std
flags=(--library-crates "$lib" --crate-name "$crate")
build/rattle object --baseline "${flags[@]}" --output "$out/$crate.object" \
    --interface build/stage5/core.interface --codegen-interface build/stage5/core.codegen-interface \
    --interface build/stage5/std.interface --codegen-interface build/stage5/std.codegen-interface "$out/main.rt"
build/rattle link --unproved "${flags[@]}" --output "$out/oracle" \
    build/stage5/{core,os,access,heap,global,alloc,std}.object "$out/$crate.object"
