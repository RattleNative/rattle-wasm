// Emit a standalone TypeScript module from the compiled field descriptors.
import { readFileSync, writeFileSync } from "node:fs";

const [wasm, output] = process.argv.slice(2);
const module = new WebAssembly.Module(readFileSync(wasm));
const api = new WebAssembly.Instance(module).exports;
const base = api.__input_base.value;
const rows = [];
for (const key of Object.keys(api).sort()) {
  const match = /^akashi::([a-z][a-z0-9_]*)::compact_fields$/.exec(key);
  if (!match) continue;
  const name = match[1];
  api[key](base);
  const fields = [0, 16, 32].map(offset => {
    const literal = Buffer.from(api.memory.buffer, base + offset, 16).toString("latin1");
    const field = /^"([ -\x7f]{1,13})":\0*$/.exec(literal);
    if (!field) throw new Error("Invalid compact field in " + name);
    return field[1];
  });
  const args = [name, ...fields].map(value => JSON.stringify(value));
  rows.push("  " + name + ": producer(" + args.join(", ") + "),");
}
if (!rows.length) throw new Error("No compact schemas found");
const sdk = readFileSync(new URL("../examples/groups/producer.ts", import.meta.url), "utf8");
writeFileSync(output, sdk + "\nexport const producers = {\n" + rows.join("\n") + "\n} as const;\n");
