#!/usr/bin/env bash
# Stage Akashi's two unchanged modules alongside the Rattle response handler.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"
mkdir -p build
src=$(mktemp -d "$root/build/response.XXXXXXXX")
trap 'rm -rf "$src"' EXIT
cp "${AKASHI:-../hono}/src/"{parser,router}.rt examples/response/reply.rt "$src/"
printf '%s\n' '#![dialect(Rattle)]' 'mod parser;' 'mod router;' 'pub mod reply;' >"$src/lib.rt"
tools/rt2wasm.sh --optimize --compact "$src/lib.rt" akashi build/response.wasm reply::respond
