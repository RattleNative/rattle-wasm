export function summarize(bytes) {
  let opaque = 0;
  let luma = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    luma += (77 * bytes[i] + 150 * bytes[i + 1] + 29 * bytes[i + 2] + 128) >> 8;
    if (bytes[i + 3] === 255) opaque++;
  }
  return { pixels: bytes.length / 4, opaque, luma };
}

// Match the SIMD kernel's packed arithmetic and count opaque pixels without
// branching. DataView handles arbitrary byte offsets and explicit endianness.
export function summarizePacked(bytes) {
  const words = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let opaque = 0;
  let luma = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    const pixel = words.getUint32(i, true);
    const rb = Math.imul(pixel & 0xff00ff, (77 << 16) | 29);
    const g = Math.imul(pixel & 0xff00, 150 << 8);
    luma += (rb + g + (128 << 16)) >>> 24;
    opaque += ((pixel >>> 24) + 1) >>> 8;
  }
  return { pixels: bytes.length / 4, opaque, luma };
}
