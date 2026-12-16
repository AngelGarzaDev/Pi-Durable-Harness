// Scheduled events server wiring: tick, submit path and CRUD messages exist in src/server.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const server = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/server.ts"), "utf8");
// F5-2 flip: the schedules load moved to bootstrapPostHarness (src/bootstrap.ts); the tick reads/writes ctx.schedules.
const bootstrap = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/bootstrap.ts"), "utf8");
// F1 flip: the ClientMessage union moved verbatim to shared/protocol.ts (build variant excluded to F2 ServerMessage), so union pins read that file; handler/wiring pins below stay on src/server.ts.
const protocol = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../shared/protocol.ts"), "utf8");
// PR2-3 flip: the CRUD branches moved verbatim to src/ws/handlers-schedules.ts (socket.*
// receivers), so their pins read that file; the tick text itself (dueFires/submit path)
// stays in src/server.ts and is pinned there above. Invariant unchanged.
const handlersSchedules = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/ws/handlers-schedules.ts"), "utf8");

test("the server loads schedules and runs a 30s tick, with an early first tick after start", () => {
	assert.match(bootstrap, /loadSchedules\(config\.dataDir\)/);
	assert.match(server, /SCHEDULE_TICK_MS = Number\(process\.env\.SCHEDULE_TICK_MS \?\? 30_000\)/);
	assert.match(server, /setInterval\(\(\) => void tickSchedules\(\)\.catch\(scheduleTickError\), SCHEDULE_TICK_MS\)/);
	assert.match(server, /setTimeout\(\(\) => void tickSchedules\(\)\.catch\(scheduleTickError\), 1000\)/);
});

test("a fire submits into the schedule's chat as followUp with a per-occurrence requestId", () => {
	assert.match(server, /dueFires\(ctx\.schedules, now\)/);
	assert.match(server, /fireRequestId\(f\.schedule\.id, f\.occurrence\)/);
	assert.match(server, /whenBusy: "followUp", requestId/);
	assert.match(server, /rec\.nextRunAt = f\.nextRunAt/);
	assert.match(server, /saveSchedules\(config\.dataDir, ctx\.schedules\)/);
});

test("CRUD messages: list, add (validated, targets a chat), delete, pause/resume, run now", () => {
	for (const t of ["schedule.list", "schedule.add", "schedule.delete", "schedule.toggle", "schedule.run"]) assert.ok(protocol.includes(`type: "${t}"`), `missing ${t}`);
	assert.match(handlersSchedules, /checkTiming\(msg\.timing\)/);
	assert.match(handlersSchedules, /makeSchedule\(\{/);
	assert.match(handlersSchedules, /rec\.nextRunAt = nextRunAfter\(rec\.timing, rec\.createdAt, Date\.now\(\)\)/);
	assert.match(handlersSchedules, /broadcastSchedules\(\)/);
});
