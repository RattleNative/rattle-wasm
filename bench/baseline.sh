#!/usr/bin/env bash
# Rebuild only the previous MIR backend and give it the exact same frontend output.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
revision=ba63840690938691048d1fcf344e9c4c91a6f98f
out=build/baseline
if [[ ${1:-} == --lowering ]]; then
    revision=f569cd34713ac5c5631b9b2f05ab8a21bb7db30d
    out=build/lowering-baseline
fi
mkdir -p "$out"
tmp=$(mktemp -d "$root/build/baseline.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
git archive "$revision" backend tools/setup.sh tools/compile.sh examples/status examples/words | tar -x -C "$tmp"
ln -s "$root/node_modules" "$tmp/node_modules"
RATTLE=$(realpath "${RATTLE:-$root/../rattle/rattle}") bash "$tmp/tools/setup.sh"
sdk="$tmp/build/sdk"
compile() {
    local name=$1 mode=$2
    shift 2
    local flags=()
    if [[ $mode != scalar ]]; then flags=("$mode" "$sdk/core.mir"); fi
    "$sdk/mir2wat" "${flags[@]}" "build/$name.mir" "$@" >"$out/$name.wat"
    node "$sdk/wat2wasm.cjs" "$out/$name.wat" -o "$out/$name.wasm"
}
compile pagination scalar pagination::pages pagination::offset pagination::count
# Both archived backends predate popcnt. Keep the scalar source and MIR
# identical on both sides of this compiler comparison.
words="$tmp/examples/words/src/lib.rt"
"$sdk/rattle-wasm" --compact "$words" words "$out/words.wasm" count
tools/rt2wasm.sh --compact "$words" words "$out/control/words.wasm" count
cmp "$out/words.mir" "$out/control/words.mir"
compile grayscale --memory grayscale::convert
if [[ ${1:-} == --lowering ]]; then
    # Both versions run the same optimization pass on the Worker modules.
    "$sdk/rattle-wasm" --optimize --compact "${AKASHI:-../hono}/src/lib.rt" akashi "$out/router.wasm" router::lookup
    RATTLE_WASM_SDK="$sdk" bash tools/json.sh --schemas "$out/reports.wasm" examples/reports/*.rt
    for name in router reports; do
        cmp "build/$name.mir" "$out/$name.mir"
    done
else
    compile router --compact akashi::router::lookup
fi
printf '%s\n' "$revision" >"$out/revision"
