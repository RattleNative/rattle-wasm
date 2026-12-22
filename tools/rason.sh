#!/usr/bin/env bash
# Build a reproducible Rason Direct Worker without editing the Rason checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
revision=73416344b413bd415e34b2e5bfaf83c8d30e5ee6
source_tree=${RASON:-../rationalproof/rason}
mkdir -p build
stage=$(mktemp -d "$PWD/build/rason.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
git -C "$source_tree" archive "$revision" src | tar -x -C "$stage"
src="$stage/src"
# Match Akashi's limit of 64 simultaneously open containers.
grep -qx 'pub const MAX_DEPTH: u8 = 127;' "$src/lib.rt"
sed -i 's/^pub const MAX_DEPTH: u8 = 127;$/pub const MAX_DEPTH: u8 = 64;/' "$src/lib.rt"
cp examples/json/batch.rt examples/rason/latency.rt "$src/"
cat >>"$src/lib.rt" <<'RT'

pub mod latency;
mod scan { pub use crate::latency::valid_json; }
mod batch;
RT
tools/rt2wasm.sh --optimize --arena "$src/lib.rt" rason build/rason.wasm \
    latency::operation latency::prefix latency::aggregate latency::valid_json
printf '%s\n' "$revision" >build/rason.revision
