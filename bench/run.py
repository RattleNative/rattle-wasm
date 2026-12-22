"""Run identical HTTP inputs against isolated local workerd processes."""
from pathlib import Path
import json
import os
import platform
import statistics
import subprocess as sp
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools.build import OUT, build_app

BIN = ROOT / "node_modules/.bin"
SUITES = {
    "app": ["hono", "rust", "mixed", "linked"],
    "json": ["hono", "plain", "reference", "wasm"],
    "events": ["hono", "plain", "wasm"],
    "router": ["regexp", "direct"],
    "large": ["regexp256", "trie256", "indexed"],
    "captures": ["regexp", "direct", "response"],
}
ARGS = sys.argv[1:] if __name__ == "__main__" else []
SUITE = ARGS[0].removeprefix("--") if ARGS else "app"
VARIANTS = SUITES[SUITE].copy()
if "--baseline" in ARGS[1:]:
    if SUITE not in ("router", "large", "json"):
        raise ValueError("The baseline comparison requires --router, --large, or --json")
    VARIANTS.append("baseline")
if "--response" in ARGS[1:]:
    if SUITE not in ("router", "large"):
        raise ValueError("The response comparison requires --router or --large")
    VARIANTS.append("response")
PREVIOUS = "776267e413ef3a5a95d29c33325eb9f5155f4bda"
if "--previous" in ARGS[1:]:
    if SUITE != "app":
        raise ValueError("The previous Fetch adapter requires --app")
    VARIANTS.append("previous")
ROUNDS = int(os.getenv("ROUNDS", "3"))
COUNT = int(os.getenv("COUNT", "20000"))
CLIENTS = int(os.getenv("CLIENTS", "12"))
WORKERD_CPUS = os.getenv("WORKERD_CPUS")


def config(name, suite=SUITE):
    # The paired comparison changes only the embedded Wasm module.
    variant = name
    if suite == "events" and name == "generic":
        name = "wasm"
    if name == "baseline":
        name = {"router": "direct", "large": "indexed", "json": "wasm"}[suite]
    if suite in ("json", "events"):
        entry = ROOT / (f"examples/{suite}/worker.js" if name in ("reference", "wasm") else f"bench/{suite}/{name}.js")
    elif suite == "word-stream":
        root = OUT / "scan" if name == "iterator-stream" else ROOT
        entry = root / ("bench/bytes/words-stream.js" if name == "hono-stream" else "examples/words/stream-worker.js")
    elif suite == "blocks" and name.startswith("hono-"):
        entry = ROOT / f"bench/bytes/{name.removeprefix('hono-')}.js"
    elif suite == "blocks":
        example = name.removeprefix("prior-")
        root = OUT / "blocks" if name.startswith("prior-") else ROOT
        entry = root / f"examples/{example}/worker.js"
    elif suite == "lowering":
        entry = ROOT / ("bench/events/hono-stats.js" if name == "hono-stats" else "examples/reports/worker.js")
    elif suite == "groups":
        entry = ROOT / f"bench/groups/{name}.js"
        name = variant = "groups-" + name
    elif suite == "distribution":
        entry = ROOT / ("examples/distribution/worker.js" if name == "combined" else f"bench/distribution/{name}.js")
        name = variant = "distribution-" + name
    elif suite in ("boundary", "parsers", "handoff"):
        entry = OUT / suite / f"{name}.js"
    elif suite == "large":
        entry = ROOT / f"bench/lookup/{name}.js"
    elif name == "response":
        entry = ROOT / "examples/response/worker.js"
    elif name == "direct":
        entry = ROOT / "examples/router/worker.js"
    elif name == "regexp":
        entry = ROOT / "bench/regexp.js"
    elif name == "previous":
        # Use the same unlinked binaries as mixed, with the earlier JS adapter.
        target = OUT / "previous"
        target.mkdir(exist_ok=True)
        for file in ["index.js", "body.js"]:
            source = sp.check_output(["git", "show", f"{PREVIOUS}:worker/{file}"], cwd=ROOT)
            (target / file).write_bytes(source)
        entry = target / "index.js"
    elif name == "linked":
        entry = ROOT / "worker/index.js"
    else:
        entry = ROOT / f"bench/{name}.js"
    sp.run([BIN / "esbuild", entry, "--format=esm", "--bundle", "--external:*.wasm",
            "--log-level=warning", f"--outfile={OUT}/{name}.js"], check=True)
    wasm = {
        "response": ["response"], "stages": ["router", "response"],
        "direct": ["router"], "indexed": ["router"],
        "mixed": ["grammar", "akashi"], "previous": ["grammar", "akashi"],
        "rust": ["rust"], "linked": ["linked"], "bounded": ["events"],
    }.get(name, [])
    main = "examples/router/worker.js" if suite != "app" else "worker/index.js"
    if suite in ("json", "events"):
        main = f"examples/{suite}/worker.js"
        if name in ("reference", "wasm"):
            wasm = [suite]

    if suite == "word-stream":
        main = str(entry.relative_to(root))
        if name != "hono-stream":
            wasm = ["words"]

    if suite == "boundary":
        main = "bench/events/transport.js"
        wasm = ["reports"]

    if suite == "groups":
        main = str(entry.relative_to(ROOT))
        wasm = {"groups-hono": [], "groups-packed": ["groups-combined"],
                "groups-reused": ["groups-output"]}.get(name, [name])

    if suite == "distribution":
        main = str(entry.relative_to(ROOT))
        wasm = {"distribution-hono": [], "distribution-separate": ["fused-separate-hybrid"],
                "distribution-combined": ["fused-distribution-hybrid"]}[name]

    if suite == "handoff":
        main = str(entry.relative_to(ROOT))
        if not name.startswith("js-"):
            wasm = ["fused-scalar-hybrid" if name.startswith("scalar-") else "fused-hybrid"]

    if suite == "parsers":
        main = "examples/rason/worker.js"
        wasm = [name]

    if suite == "lowering":
        main = str(entry.relative_to(ROOT))
        if name != "hono-stats":
            wasm = ["reports"]

    if suite == "blocks" and name.startswith("hono-"):
        main = str(entry.relative_to(ROOT))
    elif suite == "blocks":
        main = f"examples/{example}/worker.js"
        wasm = [example]

    modules = [f'(name = "{main}", esModule = embed "{name}.js")']
    folder = "baseline/" if variant == "baseline" and suite != "json" else ""
    if suite == "lowering" and variant == "reports-before":
        folder = "lowering-baseline/"
    # The grayscale comparison changes only the Fetch response constructor.
    if suite == "blocks" and name.startswith("prior-") and example != "grayscale":
        folder = "blocks/"
    for mod in wasm:
        # Both JSON builds use the same Fetch adapter and module specifier.
        file = f"json-{variant}" if suite == "json" and variant != "wasm" else mod
        if suite == "events" and variant == "generic":
            file = "events-generic"
        modules.append(f'(name = "build/{mod}.wasm", wasm = embed "{folder}{file}.wasm")')
    path = OUT / f"{variant}.capnp"
    path.write_text(f'''using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "app", worker = (
    compatibilityDate = "2026-12-01", modules = [{", ".join(modules)}]
  ))],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "app")]
);
''')
    return path


def memory(pid):
    lines = Path(f"/proc/{pid}/status").read_text().splitlines()
    return {line.split(":")[0]: int(line.split()[1]) for line in lines
            if line.startswith(("VmHWM:", "VmRSS:"))}


def measure(path):
    command = [BIN / "workerd", "serve", "--control-fd=1", path]
    if WORKERD_CPUS:
        command = ["taskset", "-c", WORKERD_CPUS, *command]
    proc = sp.Popen(command, stdout=sp.PIPE)
    try:
        port = json.loads(proc.stdout.readline())["port"]
        start = memory(proc.pid)
        args = [OUT / "load", f"http://127.0.0.1:{port}", str(proc.pid), str(CLIENTS), str(COUNT), SUITE]
        if SUITE in ("json", "events"):
            args.append(OUT / f"{SUITE}-cases.json")
        raw = sp.check_output(args, timeout=120)
        smaps = Path(f"/proc/{proc.pid}/smaps_rollup").read_text().splitlines()
        private = sum(int(line.split()[1]) for line in smaps
                      if line.startswith(("Private_Dirty:", "Private_Clean:")))
        return {"initial_kib": start["VmRSS"], "peak_kib": memory(proc.pid)["VmHWM"],
                "end_private_kib": private,
                "cases": [json.loads(line) for line in raw.splitlines()]}
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def main():
    if ROUNDS < 1 or COUNT < 1 or CLIENTS < 1:
        raise ValueError("ROUNDS, COUNT and CLIENTS must be positive")
    if SUITE == "app":
        build_app("rust", use_mir=False)
    if SUITE in ("json", "events"):
        source = f"import {{ cases }} from './bench/{SUITE}/cases.js'; console.log(JSON.stringify(cases))"
        data = sp.check_output(["node", "--input-type=module", "-e", source], cwd=ROOT)
        (OUT / f"{SUITE}-cases.json").write_bytes(data)
    mise_go = Path.home() / ".local/share/mise/installs/go/latest/bin/go"
    go = os.getenv("GO", str(mise_go) if mise_go.exists() else "go")
    sp.run([go, "build", "-o", OUT / "load", ROOT / "bench/load.go"], check=True)
    configs = {name: config(name) for name in VARIANTS}
    results = {name: [] for name in VARIANTS}
    for i in range(ROUNDS):
        for j in range(len(VARIANTS)):
            name = VARIANTS[(i+j) % len(VARIANTS)]
            results[name].append(measure(configs[name]))
            print(f"round {i+1}/{ROUNDS} {name}", flush=True)
    cpu = next(line for line in Path("/proc/cpuinfo").read_text().splitlines()
               if line.startswith("model name")).split(":")[1].strip()
    report = dict(cpu=cpu, kernel=platform.release(), clients=CLIENTS, requests=COUNT,
                  rounds=ROUNDS, runs=results,
                  workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                  go=sp.check_output([go, "version"], text=True).strip())
    if WORKERD_CPUS:
        report["workerd_cpus"] = WORKERD_CPUS
        report["driver_cpus"] = sorted(os.sched_getaffinity(0))
    filename = "http.json" if SUITE == "app" else f"{SUITE}-http.json"
    if "baseline" in VARIANTS:
        revision = "json-baseline.revision" if SUITE == "json" else "baseline/revision"
        report["baseline"] = (OUT / revision).read_text().strip()
        filename = "paired-" + filename
    if "response" in VARIANTS:
        filename = "response-" + filename
    if "previous" in VARIANTS:
        report["previous"] = PREVIOUS
        filename = "fetch-http.json"
    (OUT / filename).write_text(json.dumps(report, indent=2) + "\n")
    for name, runs in results.items():
        print(name, "median peak RSS KiB", statistics.median(r["peak_kib"] for r in runs))
        print("route, requests/s, p50 us, p95 us, main thread CPU us/request")
        for group in zip(*(r["cases"] for r in runs), strict=True):
            print(group[0]["path"], *(round(statistics.median(c[k] for c in group), 2)
                  for k in ["rps", "p50_us", "p95_us", "main_cpu_us"]))


if __name__ == "__main__":
    main()
