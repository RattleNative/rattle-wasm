import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkTargets } from "./check.js";

const { probe } = JSON.parse(readFileSync("endpoints.json"));
const { STAGE_KEY } = JSON.parse(readFileSync("stage.json"));
assert.match(probe, /^https:\/\/rattle-stage-[0-9a-f]{12}-probe\.[a-z0-9-]+\.workers\.dev$/);
assert.ok(STAGE_KEY);
assert.equal((await fetch(probe, { redirect: "error" })).status, 404);
console.log(JSON.stringify(await checkTargets(probe, STAGE_KEY), null, 2));
