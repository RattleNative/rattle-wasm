#!/usr/bin/env bash
# Installed alongside the frontend, matching interfaces, MIR backend and WABT.
set -euo pipefail
sdk=$(cd "$(dirname "$(realpath "$0")")" && pwd)
optimize=false
if [[ ${1:-} == --optimize ]]; then
    optimize=true
    shift
fi
mode=()
if [[ ${1:-} == --arena || ${1:-} == --arena-small ]]; then
    mode=("$1" "$sdk/core.mir" "$sdk/std.mir" "$sdk/alloc.mir" "$sdk/global.mir")
    shift
elif [[ ${1:-} == --memory || ${1:-} == --compact ]]; then
    mode=("$1" "$sdk/core.mir")
    shift
fi
if (( $# < 4 )); then
    echo "usage: $0 [--optimize] [--memory|--compact|--arena|--arena-small] ROOT.rt CRATE OUTPUT.wasm ITEM [ITEM...]" >&2
    exit 2
fi
src=$(realpath "$1")
crate=$2
output=$(realpath -m "$3")
shift 3
[[ $output == *.wasm && $crate =~ ^[a-zA-Z_][a-zA-Z_0-9]*$ ]] || { echo 'expected crate name and .wasm output' >&2; exit 2; }
prefix=${output%.wasm}
mkdir -p "$(dirname "$output")"
tmp=$(mktemp -d "$(dirname "$output")/.rattle-wasm.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
# Keep absolute checkout paths and temporary staging names out of source locations.
(
    cd "$(dirname "$src")"
    "$sdk/rattle" mir --library-crates core,os,access,heap,global,alloc,std \
        --crate-name "$crate" --output "$tmp/mod.mir" \
        --interface "$sdk/core.interface" --codegen-interface "$sdk/core.codegen-interface" \
        --interface "$sdk/std.interface" --codegen-interface "$sdk/std.codegen-interface" "./${src##*/}"
)
"$sdk/mir2wat" "${mode[@]}" "$tmp/mod.mir" "${@/#/$crate::}" > "$tmp/mod.wat"
node "$sdk/wat2wasm.cjs" "$tmp/mod.wat" -o "$tmp/mod.wasm"
if [[ $optimize == true ]]; then
    # Keep the original WAT for inspecting MIR lowering. Preserve observable traps.
    node "$sdk/wasm-opt.cjs" --enable-multivalue --enable-bulk-memory --enable-simd \
        -O3 --always-inline-max-function-size=80 --converge "$tmp/mod.wasm" -o "$tmp/optimized.wasm"
    mv "$tmp/optimized.wasm" "$tmp/mod.wasm"
fi
for ext in mir wat wasm; do
    mv "$tmp/mod.$ext" "$prefix.$ext"
done
