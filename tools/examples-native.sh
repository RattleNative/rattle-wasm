#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
out="$root/build/native-examples"
mkdir -p "$out"
for name in pagination words grayscale; do
    cp "$root/examples/$name/src/lib.rt" "$out/$name.rt"
done
cp "$root/test/examples.rt" "$out/main.rt"
bash "$root/tools/link-oracle.sh" "$out" examples
