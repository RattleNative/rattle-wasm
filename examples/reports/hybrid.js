import reports from "../../build/reports-hybrid.wasm";
import { reportsWorker } from "./http.js";

export default reportsWorker(reports);
