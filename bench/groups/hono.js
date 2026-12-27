import { groupRoutes } from "../../examples/groups/http.js";
import { sizes } from "./limits.js";
import { report } from "./js-report.js";

export { report };
export default groupRoutes(sizes.map(n => ["g" + n, report(n)]));
