// Assign distinct response lengths to every timed and warm-up cell.
export const arms = ["jsrows", "ordered", "simdrows", "generated", "base", "copy", "call", "both"];
export const layouts = ["declared", "rotating"];
export const copies = 16;
export const calls = 512;

export function cell(arm, layout, warm) {
  return arms.indexOf(arm) + arms.length * (layouts.indexOf(layout) + (warm ? layouts.length : 0));
}
