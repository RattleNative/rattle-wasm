#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node bench/groups/generate.js
mkdir -p build/group-prefix
for n in 2 4 8 16; do
    # Force the experimental path only below the automatic threshold.
    candidate=bench/groups/prefix.rt
    if (( n >= 8 )); then candidate="build/groups/auto$n.rt"; fi
    bash tools/json.sh --groups-hybrid "build/group-prefix/$n.wasm" \
        "build/groups/direct$n/ordered.rt" "$candidate"
done
