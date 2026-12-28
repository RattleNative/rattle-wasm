// The build appends one typed producer per compiled compact report.
function producer<F extends string, C extends string, M extends string>(
  name: string, flag: F, code: C, amount: M,
) {
  type Row = Record<F, boolean> & Record<C | M, number>;

  function encodeInto(rows: readonly Row[], target: Uint8Array<ArrayBuffer>) {
    if (target.byteLength < rows.length * 8) throw new RangeError("Reserve eight bytes per record");
    const words = new DataView(target.buffer, target.byteOffset, target.byteLength);
    let offset = 0;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const enabled = row[flag];
      const status = row[code];
      const value = row[amount];
      if (typeof enabled !== "boolean") throw new TypeError(`Row ${i} requires a Boolean ${flag}`);
      if (!Number.isInteger(status) || status < 0 || status > 0xffff) {
        throw new RangeError(`Row ${i} requires a u16 ${code}`);
      }
      if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
        throw new RangeError(`Row ${i} requires a u32 ${amount}`);
      }
      const high = value >>> 14;
      const header = status | (Number(enabled) << 16) | ((value & 0x3fff) << 17);
      words.setUint32(offset, header | (high ? 0x80000000 : 0), true);
      offset += 4;
      if (high) {
        words.setUint32(offset, high, true);
        offset += 4;
      }
    }
    return target.subarray(0, offset);
  }

  return {
    path: "/" + name,
    contentType: "application/vnd.rattle.compact.v1; schema=" + name,
    encode: (rows: readonly Row[]) => encodeInto(rows, new Uint8Array(rows.length * 8)),
    encodeInto,
  } as const;
}
