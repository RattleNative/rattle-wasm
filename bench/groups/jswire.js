import { groupRoutes, GroupReadSpare } from "../../examples/groups/http.js";
import { report, binaryReport } from "./js-report.js";
import { caseWorker } from "./ordered-probe.js";
import { readWire, wireCases } from "./wire.js";

const routes = [["auto16", report(16, true)], ["binary", binaryReport()]];
export default caseWorker(groupRoutes(routes, new GroupReadSpare(), readWire), wireCases);
