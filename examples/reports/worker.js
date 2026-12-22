import reports from "../../build/reports.wasm";
import { reportsWorker } from "./http.js";

export default reportsWorker(reports);
