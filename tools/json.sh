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
items=(batch::summarize scan::valid_json)
case ${1:-} in
    '') cp examples/json/scan.rt "$src/"
        out=build/json.wasm ;;
    --events|--events-generic|--events-raw)
        cp examples/json/scan.rt examples/events/events.rt "$src/"
        printf '\npub mod events;\npub mod schema;\n' >>"$src/lib.rt"
        items=(events::field events::aggregate events::prefix)
        out=build/events.wasm
        if [[ $1 == --events-generic ]]; then
            printf '%s\n' '#![dialect(Rattle)]' 'pub(crate) use crate::events::generic as reading;' >"$src/schema.rt"
            out=build/events-generic.wasm
        else
            cp examples/events/schema.rt "$src/"
        fi
        if [[ $1 == --events-raw ]]; then
            flags=(--memory)
            out=${2:?missing output file}
        fi ;;
    --baseline)
        revision=29364f55d9d560aa2f7f0ef93fb97e544f00e053
        git show "$revision:examples/json/scan.rt" >"$src/scan.rt"
        git show "$revision:examples/json/batch.rt" >"$src/batch.rt"
        out=build/json-baseline.wasm ;;
    --reference)
        printf '%s\n' '#![dialect(Rattle)]' \
            'pub fn valid_json(bytes: &[u8]) -> bool { crate::valid_json(bytes) }' >"$src/scan.rt"
        out=build/json-reference.wasm ;;
    --unoptimized)
        cp examples/json/scan.rt "$src/"
        flags=(--memory)
        out=${2:?missing output file} ;;
    *) echo 'usage: tools/json.sh [--events | --events-generic | --events-raw OUTPUT.wasm | --reference | --baseline | --unoptimized OUTPUT.wasm]' >&2; exit 2 ;;
esac
tools/rt2wasm.sh "${flags[@]}" "$src/lib.rt" akashi "$out" \
    "${items[@]}"
if [[ $out == build/json-baseline.wasm ]]; then
    printf '%s\n' "$revision" >build/json-baseline.revision
fi
