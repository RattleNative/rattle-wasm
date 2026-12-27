import module from "../../build/groups-lookahead.wasm";
import { decoderWorker } from "./lookahead-probe.js";

export default decoderWorker(module);
