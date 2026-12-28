#!/usr/bin/env bash
# Build a reproducible Rason Direct Worker without editing the Rason checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
revision=73416344b413bd415e34b2e5bfaf83c8d30e5ee6
source_tree=${RASON:-../rationalproof/rason}
mode=--arena
case ${1:-} in
    '') output=rason ;;
    --cache|--numbers|--both) output="rason-${1#--}" ;;
    --small|--mixed|--lines) output="rason-${1#--}"; mode=--arena-small ;;
    *) echo 'usage: tools/rason.sh [--cache|--numbers|--both|--small|--mixed|--lines]' >&2; exit 2 ;;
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
if [[ $mode == --arena-small ]]; then
    cat examples/rason/keys.rt >>"$src/parser.rt"
    sed -i 's/let mut out = String::from(first);/let mut out = key_buffer(self.input, self.pos, first)?;/' "$src/parser.rt"
    grep -Fq 'key_buffer(self.input, self.pos, first)?' "$src/parser.rt"
fi
if [[ $output == rason-cache || $output == rason-both || $mode == --arena-small ]]; then
    cat examples/rason/cache.rt >>"$src/parser/direct.rt"
    sed -i -e 's/Input, from_slice/Input, Window/' \
        -e '/while start < bytes.len()/i\    let mut window = Window::new();' \
        -e 's/from_slice::<Event>(row)/window.read::<Event>(row)/' "$src/latency.rt"
    grep -Fq 'window.read::<Event>(row)' "$src/latency.rt"
fi
if [[ $output == rason-numbers || $output == rason-both || $mode == --arena-small ]]; then
    cat examples/json/runs.rt examples/rason/numbers.rt >>"$src/parser/direct.rt"
    skip=skip_integers
    if [[ $output == rason-mixed || $output == rason-lines ]]; then
        cat examples/rason/mixed.rt >>"$src/parser/direct.rt"
        skip=skip_mixed
    fi
    sed -i "s/input.skip()?/input.$skip()?/" "$src/latency.rt"
    grep -Fq "input.$skip()?" "$src/latency.rt"
fi
cat >>"$src/lib.rt" <<'RT'

pub mod latency;
mod scan { pub use crate::latency::valid_json; }
mod batch;
RT
items=(latency::operation latency::prefix latency::aggregate latency::valid_json)
if [[ $output == rason-lines ]]; then
    cp examples/groups/output.rt "$src/group_output.rt"
    cp bench/groups/lines.rt examples/groups/frequencies.rt "$src/"
    cat bench/groups/lines-rason.rt >>"$src/latency.rt"
    cat >>"$src/lib.rt" <<'RT'
pub mod lines;
mod frequencies;
pub mod group_output;
mod fallback { pub(crate) use crate::latency::Reader; }
RT
    items=(group_output::encode lines::ranges lines::aggregate)
fi
tools/rt2wasm.sh --optimize "$mode" "$src/lib.rt" rason "build/$output.wasm" "${items[@]}"
printf '%s\n' "$revision" >"build/$output.revision"
