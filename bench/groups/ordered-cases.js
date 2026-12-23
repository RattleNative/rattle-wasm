// All six cases use the same module and response size apart from the
// identifying whitespace used to group Analytics samples.
export const layouts = ["declared", "reversed", "extra"];
export const cases = layouts.flatMap(layout => ["g16", "ordered"].map(name => ({
  name, layout, label: layout + "-" + (name === "g16" ? "standard" : "ordered"),
})));
