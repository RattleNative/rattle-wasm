#!/usr/bin/env bash
# Use one frontend, backend, and optimizer for both revisions of each kernel.
set -euo pipefail
cd "$(dirname "$0")/.."
revision=10613381b3e700330fd856c478a673dd3c2c2d4e
reader=d27df74761d6611c2c9c9ad746df5c0fb10b364b
if [[ ${1:-} == --numeric ]]; then
    revision=51050fd38bd8ddd1578c29678207c8cec8bd2f3a
fi
out="$PWD/build/scan"
mkdir -p "$out"
git archive "$revision" examples tools/json.sh tools/rt2wasm.sh | tar -x -C "$out"
printf '%s\n' "$revision" >"$out/revision"
bash tools/json.sh --latency-hybrid
if [[ ${1:-} != --numeric ]]; then
    git archive "$reader" examples/words/stream{,-worker}.js | tar -x -C "$out"
    printf '%s\n' "$reader" >"$out/reader"
    bash tools/examples.sh build words
    tools/rt2wasm.sh --optimize --compact "$out/examples/words/src/lib.rt" words "$out/words.wasm" count
fi
RATTLE_WASM_SDK=$(realpath "${RATTLE_WASM_SDK:-build/sdk}")
AKASHI=$(realpath "${AKASHI:-../hono}")
export RATTLE_WASM_SDK AKASHI
bash "$out/tools/json.sh" --latency-hybrid
cp "$out/build/latency-hybrid.wasm" build/latency-prior.wasm
