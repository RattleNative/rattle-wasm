"""Measure each producer format in a fresh process using shared or isolated Workers."""
import argparse
import base64
import json
from pathlib import Path
import subprocess as sp

from boundary import WARMUP
from group_reuse import REQUESTS, measure
from run import BIN, OUT, ROOT, ROUNDS, WORKERD_CPUS


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path, help="Staged format comparison after check.js")
    study = parser.add_mutually_exclusive_group()
    study.add_argument("--edge-fast", action="store_true", help="Compare identical JSON on four edge paths")
    study.add_argument("--edge", action="store_true", help="Compare three independent operations")
    study.add_argument("--large", action="store_true", help="Replay generated SDK bodies on isolated Workers")
    args = parser.parse_args()
    if ROUNDS <= 0 or ROUNDS % 4:
        raise ValueError("Use a positive multiple of four rounds")
    edge = args.edge or args.edge_fast
    source = """
import { producers } from "./build/edge/worker.js";
import { edgeInputs, serialize } from "./bench/edge/inputs.js";
console.log(JSON.stringify(edgeInputs(process.argv[1] === "fast").filter(f => !f.warm).map(f => ({
  name: f.arm, population: f.population, path: f.path + "?cell=" + f.label,
  answer: f.expected, type: f.type,
  body: Buffer.from(f.arm.endsWith("packed") ? producers[f.name].encode(f.rows)
    : serialize(f.rows, f.name)).toString("base64"),
}))));
""" if edge else """
import { producers } from "./build/group-sdk/reports.js";
import { largeSizes, sizeInputs } from "./bench/groups/size-inputs.js";
import { produce } from "./bench/groups/format-inputs.js";
const { latency } = producers;
console.log(JSON.stringify(sizeInputs(latency.contentType, largeSizes).filter(f => !f.warm).map(f => ({
  name: f.arm, population: f.population, path: latency.path + "?cell=" + f.label,
  answer: f.expected, type: f.type,
  body: Buffer.from(f.arm === "compact" ? latency.encode(f.rows) : produce(f)).toString("base64"),
}))));
""" if args.large else """
import { formatInputs, produce } from "./bench/groups/format-inputs.js";
console.log(JSON.stringify(formatInputs().filter(f => !f.warm).map(f => ({
  name: f.arm, population: f.population, path: "/events?cell=" + f.label,
  answer: f.expected, body: produce(f).toString("base64"),
}))));
"""
    fixtures = json.loads(sp.check_output(["node", "--input-type=module", "-e", source, "fast" if args.edge_fast else "default"], cwd=ROOT))
    isolated = args.large or edge
    cases = []
    for start in range(0, len(fixtures), 4):
        group = fixtures[start:start + 4]
        for clients in (1, 8):
            runs = {f["name"]: [] for f in group}
            for r in range(ROUNDS):
                for i in [0, 1, 3, 2]:
                    f = group[(r + i) % 4]
                    worker = f["name"] if isolated else "formats"
                    run = measure(args.build / worker / "local.capnp", clients, f["path"],
                                  base64.b64decode(f["body"]), f["answer"].encode(), not isolated,
                                  staged=True, content_type=f.get("type"))
                    runs[f["name"]].append(run)
            print(group[0]["population"], clients, "verified", flush=True)
            cases.append(dict(population=group[0]["population"], clients=clients, runs=runs))
    data = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                workerd_cpus=WORKERD_CPUS, rounds=ROUNDS, warmup=WARMUP, requests=REQUESTS, cases=cases)
    name = "edge-fast" if args.edge_fast else "edge" if args.edge else "large" if args.large else "formats"
    (OUT / f"group-{name}-local.json").write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    main()
