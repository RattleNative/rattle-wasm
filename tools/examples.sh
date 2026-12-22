#!/usr/bin/env bash
# Build one independent Worker or all examples. No Akashi or rustc dependency.
set -euo pipefail
cd "$(dirname "$0")/.."
action=$1
shift
if [[ $action == dev && $# != 1 ]]; then
    echo "Choose one Worker with npm run dev:example -- pagination|words|grayscale|rgba" >&2
    exit 2
fi
if (( $# == 0 )); then set -- pagination words grayscale rgba; fi
for example in "$@"; do
    src="examples/$example/src/lib.rt"
    case "$example" in
        pagination) flags=(); items=(pages offset count) ;;
        words) flags=(--optimize --compact); items=(count) ;;
        grayscale) flags=(--memory); items=(convert) ;;
        rgba) flags=(--optimize --compact); items=(summary); src=examples/grayscale/src/lib.rt ;;
        *) echo "Unknown example $example" >&2; exit 2 ;;
    esac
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
