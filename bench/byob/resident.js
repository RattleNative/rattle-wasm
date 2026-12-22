import assert from "node:assert/strict";

const kernels = {
  "/http/latency": ["latency::aggregate", ["records", "matched", "sum", "min", "max"]],
  "/words": ["words::count", ["lines", "words", "bytes"]],
  "/rgba": ["rgba::summary", ["pixels", "opaque", "luma"]],
};

// This synchronous control requires identical, independently valid blocks.
// A private page lets us preload one block and leave it there between calls.
export function replay(module, fixture) {
  const blockSize = 16384;
  const api = new WebAssembly.Instance(module).exports;
  const [name, fields] = kernels[fixture.path];
  const call = api["akashi::" + name];
  const base = api.__input_base.value;
  const json = fixture.path === "/http/latency";
  const output = base + (json ? 56 : 0);
  const descriptor = base + (json ? 104 : 24);
  const input = new Uint8Array(api.memory.buffer, base + (json ? 312 : 40), blockSize);
  const view = new DataView(api.memory.buffer);
  view.setBigUint64(descriptor, BigInt(input.byteOffset), true);
  view.setBigUint64(descriptor + 8, BigInt(blockSize), true);

  const bytes = new Uint8Array(Buffer.from(fixture.body));
  assert.equal(bytes.length, 1048576);
  const blocks = [];
  input.set(bytes.subarray(0, blockSize));
  for (let i = 0; i < bytes.length; i += blockSize) {
    const block = bytes.subarray(i, i + blockSize);
    assert.deepEqual(block, input);
    blocks.push(block);
  }
  const first = input[0];
  const last = input.at(-1);
  call(output, descriptor);
  const part = Object.fromEntries(fields.map((field, i) =>
    [field, Number(view.getBigUint64(output + i * 8, true))]));
  const totals = {};
  for (const field of fields) {
    totals[field] = ["min", "max"].includes(field) ? part[field] : part[field] * blocks.length;
  }
  if (json) totals.count = totals.matched;
  // The repeated text fixture ends and starts inside the same word.
  if (fixture.path === "/words") {
    assert.equal(first, 120);
    assert.equal(last, 120);
    totals.words -= blocks.length - 1;
  }
  assert.deepEqual(totals, JSON.parse(fixture.expected));

  function run(copy, compute) {
    let sum = 0;
    for (const block of blocks) {
      if (copy) input.set(block);
      if (compute) {
        call(output, descriptor);
        sum += view.getUint32(output + 8, true);
      } else {
        sum += input[0] + input[blockSize - 1];
      }
    }
    return sum;
  }
  return {
    blocks: blocks.length,
    copy: { run: () => run(true, false), expected: (first + last) * blocks.length },
    resident: { run: () => run(false, true), expected: part[fields[1]] * blocks.length },
    complete: { run: () => run(true, true), expected: part[fields[1]] * blocks.length },
    verify: () => assert.deepEqual(input, blocks[0]),
  };
}
