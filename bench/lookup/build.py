"""Build the rustc Wasm control from the same pinned Akashi sources."""
from pathlib import Path
import os
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from tools.build import AKASHI, OUT, compat

dest = OUT / "lookup"
dest.mkdir(exist_ok=True, parents=True)
for name in ["router", "parser"]:
    source = (AKASHI / "src" / f"{name}.rt").read_text()
    (dest / f"{name}.rs").write_text(compat(name, source, False))
(dest / "control.rs").write_text(Path(__file__).with_name("control.rs").read_text())
shim = Path.home() / ".cargo/bin/rustc"
rustc = os.getenv("RUSTC", str(shim) if shim.exists() else "rustc")
subprocess.run([
    rustc, "--edition=2021", "--crate-type=cdylib", "--target=wasm32-unknown-unknown",
    "-Copt-level=3", "-Cpanic=abort", "-Cstrip=symbols", "-Clink-arg=-zstack-size=65536",
    "-Adead_code", dest / "control.rs", "-o", dest / "control.wasm",
], check=True)
(dest / "version").write_bytes(subprocess.check_output([rustc, "--version"]))
