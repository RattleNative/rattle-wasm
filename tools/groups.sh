#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node bench/groups/generate.js
schemas=(build/groups/g{2,4,8,16}.rt)
bash tools/json.sh --groups-hybrid build/groups-combined.wasm "${schemas[@]}"
bash tools/json.sh --groups-separate-hybrid build/groups-separate.wasm "${schemas[@]}"
bash tools/json.sh --groups-output-hybrid build/groups-output.wasm "${schemas[@]}"
