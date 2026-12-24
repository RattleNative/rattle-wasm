export const layouts = ["declared", "mixed"];
export const names = ["ordered", "batched", "prefix"];
export const cases = layouts.flatMap(layout => names.map(name => ({
  name, layout, label: layout + "-" + name,
})));
