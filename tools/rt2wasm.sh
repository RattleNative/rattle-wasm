#!/usr/bin/env bash
set -euo pipefail
project=$(cd "$(dirname "$0")/.." && pwd)
if [[ -n ${RATTLE_WASM_SDK:-} ]]; then
    exec "$RATTLE_WASM_SDK/rattle-wasm" "$@"
fi
compiler="$project/build/sdk/rattle-wasm"
for input in "$project"/{backend/main.rt,tools/setup.sh,tools/compile.sh,package-lock.json} \
             "${RATTLE:-$project/../rattle/rattle}/build/rattle"; do
    if [[ ! -x "$compiler" || "$input" -nt "$compiler" ]]; then
        "$project/tools/setup.sh" >&2
        break
    fi
done
exec "$compiler" "$@"
