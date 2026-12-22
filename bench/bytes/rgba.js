export function summarize(bytes) {
  let opaque = 0;
  let luma = 0;
  for (let i = 0; i < bytes.length; i += 4) {
    luma += (77 * bytes[i] + 150 * bytes[i + 1] + 29 * bytes[i + 2] + 128) >> 8;
    if (bytes[i + 3] === 255) opaque++;
  }
  return { pixels: bytes.length / 4, opaque, luma };
}
