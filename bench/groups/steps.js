// Distinct lengths let Workers Analytics identify the stage on one deployment.
export const steps = ["read", "bridge", "lines", "parsed", "grouped", "hono"];

export function responseSize(step) {
  return 1024 + steps.indexOf(step);
}
