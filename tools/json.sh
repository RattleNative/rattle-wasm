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
# The scanner and the staged Rason parser use the same byte-level kernels.
mkdir "$src/scan"
cp examples/json/runs.rt "$src/scan/"
flags=(--optimize --compact)
items=(batch::summarize scan::valid_json)
case ${1:-} in
    '') cp examples/json/scan.rt "$src/"
        out=build/json.wasm ;;
    --edge-fast-hybrid|--edge-hybrid|--latency|--latency-generic|--latency-hybrid|--fused-hybrid|--fused-scalar-hybrid|--fused-distribution-hybrid|--fused-separate-hybrid|--events|--events-generic|--events-raw|--groups-hybrid|--groups-compact-hybrid|--groups-output-hybrid|--groups-phases-hybrid|--groups-separate-hybrid|--schemas|--schemas-hybrid|--schemas-generic|--schemas-raw|--schemas-restart)
        cp examples/json/scan.rt examples/events/events.rt "$src/"
        printf '\npub mod events;\npub mod schema;\n' >>"$src/lib.rt"
        items=(events::field events::aggregate events::prefix)
        out=build/events.wasm
        cp examples/events/schema.rt "$src/"
        if [[ $1 == --schemas-restart ]]; then
            # Pin the last matcher that restarted an entire document on fallback.
            revision=8cbf701455f3e7dcf3ef6f44155a1b5d5225712c
            git show "$revision:examples/json/scan.rt" >"$src/scan.rt"
            git show "$revision:examples/events/schema.rt" >"$src/schema.rt"
        fi
        specialize=true
        if [[ $1 == *-generic ]]; then
            specialize=false
            out=build/events-generic.wasm
        fi
        printf 'const SPECIALIZE: bool = %s;\n' "$specialize" >>"$src/lib.rt"
        if [[ $1 == --latency* || $1 == --fused-* ]]; then
            cp examples/reports/latency.rt "$src/"
            printf 'pub mod latency;\n' >>"$src/lib.rt"
            items=(latency::operation latency::prefix latency::aggregate scan::valid_json)
            out="build/${1#--}.wasm"
            if [[ $1 == --fused-* ]]; then
                # Compile all kernels in one crate so they share one stack and host region.
                cp examples/words/src/lib.rt "$src/words.rt"
                if [[ $1 == --fused-scalar-hybrid ]]; then
                    # Change only the RGBA source in the paired HTTP benchmark.
                    git show d8ddb0f5b673ad99793beacfcd4843c5fa65e8e8:examples/grayscale/src/lib.rt >"$src/rgba.rt"
                else
                    cp examples/grayscale/src/lib.rt "$src/rgba.rt"
                fi
                printf 'pub mod words;\npub mod rgba;\n' >>"$src/lib.rt"
                items+=(words::count rgba::summary)
                if [[ $1 == --fused-distribution-hybrid || $1 == --fused-separate-hybrid ]]; then
                    # Keep the original example and its exports independent of this study.
                    items=()
                    combined=true
                    if [[ $1 == --fused-separate-hybrid ]]; then
                        combined=false
                        items+=(latency::aggregate rgba::summary)
                    fi
                    printf 'const COMBINED: bool = %s;\n' "$combined" >>"$src/lib.rt"
                    for kernel in latency rgba; do
                        mkdir "$src/$kernel"
                        cp "examples/distribution/$kernel.rt" "$src/$kernel/distribution.rt"
                        printf '\npub mod distribution;\n' >>"$src/$kernel.rt"
                        items+=("$kernel::distribution::report")
                    done
                fi
            fi
        fi
        if [[ $1 == --edge-hybrid || $1 == --edge-fast-hybrid ]]; then
            out=build/edge/worker.wasm
            cp examples/events/simd.rt "$src/schema_simd.rt"
            cp examples/edge/*.rt "$src/"
            printf '\nmod schema_simd;\nmod records;\n' >>"$src/lib.rt"
            items=()
            for name in gateway webhook analytics; do
                printf 'pub mod %s;\n' "$name" >>"$src/lib.rt"
                items+=("$name::compact_fields" "$name::process")
            done
            if [[ $1 == --edge-fast-hybrid ]]; then
                out=build/edge-fast/worker.wasm
                mkdir -p "$src/analytics"
                cp examples/edge/fast/analytics.rt "$src/analytics/vector.rt"
                printf '\npub mod vector;\n' >>"$src/analytics.rt"
                cp examples/edge/fast/execute.rt "$src/edge.rt"
                cp examples/groups/output.rt "$src/group_output.rt"
                printf 'mod group_output;\npub mod edge;\n' >>"$src/lib.rt"
                items+=(analytics::vector::reduce edge::execute)
            fi
        fi
        if [[ $1 == --schemas* || $1 == --groups* ]]; then
            if [[ $1 == --groups* ]]; then
                items=()
                cp examples/events/simd.rt "$src/schema_simd.rt"
                cp examples/groups/frequencies.rt "$src/"
                printf 'mod schema_simd;\nmod frequencies;\n' >>"$src/lib.rt"
            fi
            if [[ $1 == --groups-compact-hybrid ]]; then
                cp examples/groups/transport.rt "$src/"
                printf 'mod transport;\n' >>"$src/lib.rt"
            fi
            if [[ $1 == --groups-compact-hybrid || $1 == --groups-output-hybrid || $1 == --groups-phases-hybrid ]]; then
                cp examples/groups/output.rt "$src/group_output.rt"
                printf 'pub mod group_output;\n' >>"$src/lib.rt"
                items+=(group_output::encode)
            fi
            out=${2:?missing output file}
            (( $# >= 3 )) || { echo 'Expected at least one schema file' >&2; exit 2; }
            for file in "${@:3}"; do
                name=${file##*/}
                name=${name%.rt}
                if [[ $file != *.rt || ! $name =~ ^[a-z][a-z0-9_]*$ || -e $src/$name.rt ]]; then
                    echo "Invalid or conflicting schema module: $file" >&2
                    exit 2
                fi
                if [[ $file -ef bench/groups/lines.rt ]]; then
                    cp bench/groups/lines-akashi.rt "$src/fallback.rt"
                    printf 'mod fallback;\n' >>"$src/lib.rt"
                fi
                cp -- "$file" "$src/$name.rt"
                printf 'pub mod %s;\n' "$name" >>"$src/lib.rt"
                if [[ $1 == --groups-output-hybrid && $file -ef bench/groups/touch.rt ]]; then
                    items+=("$name::touch")
                    continue
                fi
                case "$1" in
                    --groups-compact-hybrid)
                        items+=("$name::ranges" "$name::aggregate" "$name::aggregate_compact" "$name::compact_fields") ;;
                    --groups-phases-hybrid)
                        cat bench/groups/phases.rt >>"$src/$name.rt"
                        items+=("$name::ranges" "$name::aggregate" "$name::bridge" "$name::lines" "$name::parsed") ;;
                    --groups-hybrid|--groups-output-hybrid) items+=("$name::ranges" "$name::aggregate") ;;
                    --groups-separate-hybrid) items+=("$name::ranges" "$name::single") ;;
                    *) items+=("$name::aggregate" "$name::prefix" "$name::operation") ;;
                esac
            done
        fi
        if [[ $1 == *-raw ]]; then
            flags=(--memory)
            out=${2:?missing output file}
        fi ;;
    --events-hand)
        # Preserve the last hand-written matcher as a paired benchmark control.
        revision=5f6f10e51142ef8be57932402c6ead79dac06e36
        cp examples/json/scan.rt "$src/"
        for file in events schema; do
            git show "$revision:examples/events/$file.rt" >"$src/$file.rt"
        done
        printf '\npub mod events;\npub mod schema;\n' >>"$src/lib.rt"
        items=(events::field events::aggregate events::prefix)
        out=build/events-hand.wasm ;;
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
    *) echo 'usage: tools/json.sh [--edge[-fast]-hybrid | --latency[-generic|-hybrid] | --fused-hybrid | --fused-distribution-hybrid | --fused-separate-hybrid | --events | --events-hand | --events-generic | --events-raw OUTPUT.wasm | --groups[-compact|-separate|-output|-phases]-hybrid OUTPUT.wasm FILE.rt... | --schemas[-hybrid|-generic|-raw|-restart] OUTPUT.wasm FILE.rt... | --reference | --baseline | --unoptimized OUTPUT.wasm]' >&2; exit 2 ;;
esac
if [[ ${1:-} == *-hybrid ]]; then
    sed -i 's/array_step!(leaf,/array_step!(hybrid,/' "$src/scan.rt"
    grep -Fq 'array_step!(hybrid,' "$src/scan.rt"
fi
tools/rt2wasm.sh "${flags[@]}" "$src/lib.rt" akashi "$out" \
    "${items[@]}"
if [[ $out == build/json-baseline.wasm ]]; then
    printf '%s\n' "$revision" >build/json-baseline.revision
fi
if [[ ${1:-} == --groups-compact-hybrid || ${1:-} == --edge-hybrid ]]; then
    node tools/group-producer.js "$out" "${out%.wasm}.ts"
fi
