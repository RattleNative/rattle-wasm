#!/usr/bin/env bash
# The sole dependency on Rattle's internal build layout for the core tool.
# Prepare a relocatable, local SDK. No sibling checkout is used at run time.
set -eo pipefail
project=$(cd "$(dirname "$0")/.." && pwd)
source_tree=${RATTLE:-$project/../rattle/rattle}
if [[ ! -x "$source_tree/build/rattle" || ! -f "$source_tree/build/stage5/codegen.object" ]]; then
    echo "Set RATTLE to a bootstrapped Rattle tree containing build/rattle and build/stage5." >&2
    exit 1
fi
if [[ ! -f "$project/node_modules/wabt/bin/wat2wasm" || ! -f "$project/node_modules/binaryen/bin/wasm-opt" ]]; then
    echo 'Run npm ci to install WABT and Binaryen before creating the SDK.' >&2
    exit 1
fi
mkdir -p "$project/build"
sdk=$(mktemp -d "$project/build/setup.XXXXXXXX")
trap 'rm -rf "$sdk"' EXIT
cd "$source_tree"
source bootstrap/steps.sh
lib=core,os,access,heap,global,alloc,std
interfaces=()
for dep in core std base mir layout limits file_header codegen encoding mir_library compiler_source; do
    interfaces+=(--interface "build/stage5/$dep.interface" --codegen-interface "build/stage5/$dep.codegen-interface")
done
build/rattle mir --library-crates "$lib" --crate-name core --output "$sdk/core.mir" library/core/src/lib.rt
# Only arena profiles load these dependencies. The allocator replaces the native
# global hooks and needs no OS, runtime, or native heap in the Wasm module.
for dep in alloc std; do
    options=()
    for path in $(dependencies "library/$dep"); do
        dependency=build/stage5/$(name "$path")
        options+=(--interface "$dependency.interface" --codegen-interface "$dependency.codegen-interface")
    done
    build/rattle mir --library-crates "$lib" --crate-name "$dep" --output "$sdk/$dep.mir" "${options[@]}" "library/$dep/src/lib.rt"
done
build/rattle mir --library-crates "$lib" --crate-name global --output "$sdk/global.mir" \
    --interface build/stage5/core.interface --codegen-interface build/stage5/core.codegen-interface "$project/backend/arena.rt"
build/rattle object --baseline --library-crates "$lib" --crate-name wasm --output "$sdk/wasm.object" "${interfaces[@]}" "$project/backend/main.rt"
objects=(build/stage5/compiler_source.object)
for crate_path in $({ crates compiler/backend/bodies:mir_library; crates compiler/cli/header:file_header; } | sort -u); do
    objects+=("build/stage5/$(name "$crate_path").object")
done
build/rattle link --unproved --library-crates "$lib" --crate-name wasm --output "$sdk/mir2wat" "${objects[@]}" "$sdk/wasm.object"
rm "$sdk/wasm.object"
cp --reflink=auto build/rattle build/stage5/{core,std}.{interface,codegen-interface} "$sdk/"
cp "$project/node_modules/wabt/bin/wat2wasm" "$sdk/wat2wasm.cjs"
cp "$project/node_modules/binaryen/bin/wasm-opt" "$sdk/wasm-opt.cjs"
cp "$project/node_modules/binaryen/LICENSE" "$sdk/BINARYEN-LICENSE"
cp "$project/tools/compile.sh" "$sdk/rattle-wasm"
cp LICENSE NOTICE "$sdk/"
cp ../NOTICE "$sdk/RATTLE-NOTICE"
cp "$project/node_modules/wabt/LICENSE" "$sdk/WABT-LICENSE"
head -1 "$sdk/core.interface" > "$sdk/version"
"$sdk/rattle-wasm" "$project/examples/status/src/lib.rt" status "$sdk/smoke.wasm" classify
rm "$sdk"/smoke.{wasm,mir,wat}
# Only replace our own generated SDK, and only after the smoke build passed.
if [[ -e "$project/build/sdk" ]]; then
    [[ -f "$project/build/sdk/version" && -x "$project/build/sdk/mir2wat" ]] || { echo 'Unexpected build/sdk directory' >&2; exit 1; }
    mv "$project/build/sdk" "$sdk/previous"
fi
mv "$sdk" "$project/build/sdk"
rm -rf "$project/build/sdk/previous"
echo "Ready: $project/build/sdk/rattle-wasm"
