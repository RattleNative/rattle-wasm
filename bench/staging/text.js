export function variableWords() {
  // Vary word lengths and separator positions without relying on a host RNG.
  let state = 12345;
  let varied = "";
  while (varied.length < 16384) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    varied += "x".repeat(1 + (state >>> 28)) + " \n\t "[(state >>> 24) & 3];
  }
  return varied.slice(0, 16384);
}
