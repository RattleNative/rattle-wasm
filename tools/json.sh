#!/usr/bin/env bash
# Stage the Worker beside Akashi. The control uses the same compiler and ABI.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p build
src=$(mktemp -d "$PWD/build/json.XXXXXXXX")
trap 'rm -rf "$src"' EXIT
cp "${AKASHI:-../hono}/src/"*.rt examples/json/batch.rt "$src/"
printf '\npub mod batch;\npub mod scan;\n' >>"$src/lib.rt"
# Expose the grammar primitives only in the temporary crate.
sed -E -i 's/^fn (string_step|step|atom|space)\(/pub(crate) fn \1(/' "$src/grammar.rt"
flags=(--optimize --compact)
case ${1:-} in
    '') cp examples/json/scan.rt "$src/"
        out=build/json.wasm ;;
    --reference)
        printf '%s\n' '#![dialect(Rattle)]' \
            'pub fn valid_json(bytes: &[u8]) -> bool { crate::valid_json(bytes) }' >"$src/scan.rt"
        out=build/json-reference.wasm ;;
    --unoptimized)
        cp examples/json/scan.rt "$src/"
        flags=(--memory)
        out=${2:?missing output file} ;;
    *) echo 'usage: tools/json.sh [--reference | --unoptimized OUTPUT.wasm]' >&2; exit 2 ;;
esac
tools/rt2wasm.sh "${flags[@]}" "$src/lib.rt" akashi "$out" \
    batch::summarize scan::valid_json
