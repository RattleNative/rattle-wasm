#!/usr/bin/env bash
# Keep Akashi's validator and its core UTF-8 checks intact. Add a batch entry point.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
src=$(mktemp -d "$PWD/build/json.XXXXXXXX")
trap 'rm -rf "$src"' EXIT
cp "${AKASHI:-../hono}/src/"*.rt examples/json/batch.rt "$src/"
printf '\npub mod batch;\n' >>"$src/lib.rt"
tools/rt2wasm.sh --optimize --compact "$src/lib.rt" akashi build/json.wasm body::valid_json batch::summarize
