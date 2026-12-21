#!/usr/bin/env bash
# Rebuild only the previous MIR backend and give it the exact same frontend output.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
revision=ba63840690938691048d1fcf344e9c4c91a6f98f
mkdir -p build/baseline
tmp=$(mktemp -d "$root/build/baseline.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
git archive "$revision" backend tools/setup.sh tools/compile.sh examples/status | tar -x -C "$tmp"
ln -s "$root/node_modules" "$tmp/node_modules"
RATTLE=$(realpath "${RATTLE:-$root/../rattle/rattle}") bash "$tmp/tools/setup.sh"
sdk="$tmp/build/sdk"
compile() {
    local name=$1 mode=$2
    shift 2
    local flags=()
    if [[ $mode != scalar ]]; then flags=("$mode" "$sdk/core.mir"); fi
    "$sdk/mir2wat" "${flags[@]}" "build/$name.mir" "$@" >"build/baseline/$name.wat"
    node "$sdk/wat2wasm.cjs" "build/baseline/$name.wat" -o "build/baseline/$name.wasm"
}
compile pagination scalar pagination::pages pagination::offset pagination::count
compile words --compact words::count
compile grayscale --memory grayscale::convert
compile router --compact akashi::router::lookup
printf '%s\n' "$revision" >build/baseline/revision
