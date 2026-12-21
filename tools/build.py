"""Build the MIR subset and a pinned Akashi compatibility port in build/."""
import hashlib
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
AKASHI = Path(os.environ.get("AKASHI", ROOT.parent / "hono")).resolve()
OUT = ROOT / "build"
PORT = OUT / "compat"

# Text edits are specific to these files. Refuse to guess at new source syntax.
PIN = {
    "grammar": "15421c98d8e0f9b0efa6b660e9872372099649a2b9e9f09dc96c6adafba48749",
    "parser": "1b2f0f98b6c3f3a1e72b3484b2fedc411afdcab609130009ffc5fbddec5687d4",
    "router": "03c7d26d0fae5c70b409ff9fe08e4ab2ba8ca68b91ea035e123605e0c0b80c33",
    "json": "79a4fff9674e288debbeb6c471c99195b490e733e18139e4045a1b5db2f0514a",
}


def replace_once(src, old, new):
    if src.count(old) != 1:
        raise ValueError(f"expected one occurrence of {old!r}")
    return src.replace(old, new)


def compat(name, src, use_mir):
    if name in PIN and hashlib.sha256(src.encode()).hexdigest() != PIN[name]:
        raise ValueError(f"review compatibility edits for changed {name}.rt")
    if name in ("router", "parser", "grammar"):
        src = re.sub(r"(?m)^(?:#!\[dialect\(Rattle\)\]| *#\[total\]|ghost .*|#\[derive\(Drop\)\])\n", "", src)
        src = re.sub(r"(?m)^    (?:requires|ensures) [^{]*\{[^}]*\}\n", "", src)
    if name == "router":
        src = src.replace("use std::marker::Model;", "")
        src = re.sub(r"(?ms)^impl<'p> Model .*?^}\n", "", src)
    if name == "json":
        # Stable rustc lacks portable_simd. Retain Akashi's 8-byte and scalar paths.
        src = re.sub(r"^use std::simd::.*\n", "", src)
        src = src[:src.index("    // As in Rason")] + src[src.index("    // For short runs"):]
    if name == "grammar" and use_mir:
        for fn, params, args, result in [
            ("advance", "state: u8, byte: u8", "state, byte", "u8"),
            ("string_step", "mode: u8, b: u8", "mode, b", "u8"),
            ("marker", "b: u8", "b", "bool"),
            ("space", "b: u8", "b", "bool"),
        ]:
            # Avoid exposing Rust's bool representation at the module boundary.
            signature = f"fn {fn}({params}) -> {result}"
            start = src.index(signature + "\n{")
            end = src.index("\n}", start) + 2
            convert = " != 0" if result == "bool" else ""
            wrapper = f'''{signature} {{
    #[link(wasm_import_module = "rattle")]
    extern "C" {{
        #[link_name = "akashi::grammar::{fn}"]
        fn step({params}) -> u8;
    }}
    unsafe {{ step({args}){convert} }}
}}'''
            src = src[:start] + wrapper + src[end:]
    return src


def generate(port, use_mir):
    port.mkdir(parents=True, exist_ok=True)
    src = AKASHI / "src"
    lib = (src / "lib.rt").read_text().split("#[cfg(test)]", 1)[0]
    for item in ["#![dialect(Rust)]", "mod runtime;", "pub use runtime::{serve, serve_workers};"]:
        lib = replace_once(lib, item, "")
    for name in re.findall(r"\bmod (\w+);", lib):
        (port / f"{name}.rs").write_text(compat(name, (src / f"{name}.rt").read_text(), use_mir))
    hello = (AKASHI / "examples/hello/src/main.rt").read_text()
    begin = hello.index("    let mut app = App::new();")
    end = hello.index("    serve_workers(&app.compile(), 2)", begin)
    lib += "\nmod routes;\nfn service() -> Service {\n" + hello[begin:end]
    lib += "    routes::register(&mut app);\n    app.compile()\n}\n"
    lib += (ROOT / "worker/abi.rs").read_text()
    (port / "lib.rs").write_text(lib)
    (port / "routes.rs").write_text((ROOT / "worker/routes.rt").read_text())


def build_app(name="akashi", use_mir=True):
    port = PORT if use_mir else OUT / "rust-control"
    generate(port, use_mir)
    rustup_shim = Path.home() / ".cargo/bin/rustc"
    rustc = os.environ.get("RUSTC", rustup_shim if rustup_shim.exists() else "rustc")
    subprocess.run([
        rustc, "--edition=2021", "--crate-name=akashi", "--crate-type=cdylib",
        "--target=wasm32-unknown-unknown", "-Copt-level=s", "-Cpanic=abort",
        "-Coverflow-checks=yes", "-Cstrip=symbols", "-Cdebuginfo=0",
        "-Clink-arg=-zstack-size=131072", "-Clink-arg=--max-memory=16777216", "-Adead_code", "-Aunused_labels",
        port / "lib.rs", "-o", OUT / f"{name}.wasm",
    ], check=True)


def link_app():
    # Resolve the four Rattle imports before deployment so the optimizer can
    # inline grammar transitions inside the JSON scanner. Keep both inputs for
    # differential tests and the unlinked benchmark.
    binaryen = ROOT / "node_modules/.bin"
    flags = ["--enable-sign-ext", "--enable-bulk-memory"]
    merged = OUT / "merged.wasm"
    subprocess.run([
        binaryen / "wasm-merge", OUT / "akashi.wasm", "akashi", OUT / "grammar.wasm",
        "rattle", *flags, "-o", merged,
    ], check=True)
    subprocess.run([
        binaryen / "wasm-opt", merged, *flags, "-O3", "--converge",
        "--flexible-inline-max-function-size=240", "-o", OUT / "linked.wasm",
    ], check=True)


if __name__ == "__main__":
    subprocess.run([
        ROOT / "tools/rt2wasm.sh", AKASHI / "src/lib.rt", "akashi", OUT / "grammar.wasm",
        "grammar::advance", "grammar::string_step", "grammar::marker", "grammar::space",
    ], check=True)
    build_app()
    link_app()
