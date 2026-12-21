#!/usr/bin/env bash
# Build one independent Worker or all three. No Akashi or rustc dependency.
set -euo pipefail
cd "$(dirname "$0")/.."
action=$1
shift
if [[ $action == dev && $# != 1 ]]; then
    echo "Choose one Worker with npm run dev:example -- pagination|words|grayscale" >&2
    exit 2
fi
if (( $# == 0 )); then set -- pagination words grayscale; fi
for example in "$@"; do
    case "$example" in
        pagination) flags=(); items=(pages offset count) ;;
        words) flags=(--optimize --compact); items=(count) ;;
        grayscale) flags=(--memory); items=(convert) ;;
        *) echo "Unknown example $example" >&2; exit 2 ;;
    esac
    src="examples/$example/src/lib.rt"
    case "$action" in
        build|bundle|dev)
            tools/rt2wasm.sh "${flags[@]}" "$src" "$example" "build/$example.wasm" "${items[@]}"
            if [[ $action == dev ]]; then
                exec wrangler dev --config "examples/$example/wrangler.jsonc" --local
            elif [[ $action == bundle ]]; then
                wrangler deploy --config "examples/$example/wrangler.jsonc" --dry-run --outdir "$PWD/dist/$example"
            fi
            ;;
        *) echo "Expected build, dev, or bundle" >&2; exit 2 ;;
    esac
done
