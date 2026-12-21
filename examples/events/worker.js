import events from "../../build/events.wasm";
import { bindEvents } from "./binding.js";
import { createWorker } from "./fetch.js";

export default createWorker(bindEvents(events));
