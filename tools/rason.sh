#!/usr/bin/env bash
# Build a reproducible Rason Direct Worker without editing the Rason checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
revision=73416344b413bd415e34b2e5bfaf83c8d30e5ee6
source_tree=${RASON:-../rationalproof/rason}
case ${1:-} in
    '') output=rason ;;
    --cache|--numbers|--both) output="rason-${1#--}" ;;
    *) echo 'usage: tools/rason.sh [--cache|--numbers|--both]' >&2; exit 2 ;;
esac
mkdir -p build
stage=$(mktemp -d "$PWD/build/rason.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
git -C "$source_tree" archive "$revision" src | tar -x -C "$stage"
src="$stage/src"
# Match Akashi's limit of 64 simultaneously open containers.
grep -qx 'pub const MAX_DEPTH: u8 = 127;' "$src/lib.rt"
sed -i 's/^pub const MAX_DEPTH: u8 = 127;$/pub const MAX_DEPTH: u8 = 64;/' "$src/lib.rt"
cp examples/json/batch.rt examples/rason/latency.rt "$src/"
# Reject a stale substitution instead of measuring a second copy of the control.
if [[ $output == rason-cache || $output == rason-both ]]; then
    cat examples/rason/cache.rt >>"$src/parser/direct.rt"
    sed -i -e 's/Input, from_slice/Input, Window/' \
        -e '/while start < bytes.len()/i\    let mut window = Window::new();' \
        -e 's/from_slice::<Event>(row)/window.read::<Event>(row)/' "$src/latency.rt"
    grep -Fq 'window.read::<Event>(row)' "$src/latency.rt"
fi
if [[ $output == rason-numbers || $output == rason-both ]]; then
    cat examples/rason/numbers.rt >>"$src/parser/direct.rt"
    sed -i 's/input.skip()?/input.skip_integers()?/' "$src/latency.rt"
    grep -Fq 'input.skip_integers()?' "$src/latency.rt"
fi
cat >>"$src/lib.rt" <<'RT'

pub mod latency;
mod scan { pub use crate::latency::valid_json; }
mod batch;
RT
tools/rt2wasm.sh --optimize --arena "$src/lib.rt" rason "build/$output.wasm" \
    latency::operation latency::prefix latency::aggregate latency::valid_json
printf '%s\n' "$revision" >"build/$output.revision"
