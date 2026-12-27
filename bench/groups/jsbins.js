import { GroupReadSpare, groupRoutes } from "../../examples/groups/http.js";
import { report } from "./js-report.js";

export default groupRoutes([8, 16].map(n => ["auto" + n, report(n, true)]), new GroupReadSpare());
