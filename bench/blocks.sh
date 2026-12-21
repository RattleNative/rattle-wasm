#!/usr/bin/env bash
# Rebuild the previous sources with the current frontend and backend.
set -euo pipefail
cd "$(dirname "$0")/.."
revision=9d1508f2066e0ed8cc9133f5dad37ec1309b415f
out="$PWD/build/blocks"
mkdir -p "$out"
git archive "$revision" examples worker/body.js tools/json.sh tools/rt2wasm.sh | tar -x -C "$out"
printf '%s\n' "$revision" >"$out/revision"
bash tools/examples.sh build words grayscale
bash tools/json.sh --schemas build/reports.wasm examples/reports/*.rt
tools/rt2wasm.sh --compact "$out/examples/words/src/lib.rt" words "$out/words.wasm" count
tools/rt2wasm.sh --optimize --compact "$out/examples/words/src/lib.rt" words "$out/scalar-opt.wasm" count
tools/rt2wasm.sh --compact examples/words/src/lib.rt words "$out/simd-plain.wasm" count
RATTLE_WASM_SDK=$(realpath "${RATTLE_WASM_SDK:-build/sdk}")
AKASHI=$(realpath "${AKASHI:-../hono}")
export RATTLE_WASM_SDK AKASHI
bash "$out/tools/json.sh" --schemas "$out/reports.wasm" "$out"/examples/reports/*.rt
