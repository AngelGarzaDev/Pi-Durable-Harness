// Arch F PR2-3: the 5 schedule WS handlers (schedules, schedule-add, schedule-delete,
// schedule-toggle, schedule-run), moved verbatim from handleMessage in src/server.ts. The only
// renames are the session receivers (send->socket.send, active->socket.active,
// schedulesPayload/broadcastSchedules/submitSchedulePrompt->socket.*) and the ctx receivers
// for the server locals that alias AppContext fields (harness/config -> ctx.<field>); imports
// from the owning modules keep their identical names. This module never imports src/server.ts.
import type { ConversationId } from "@earendil-works/pi-durable";
import { titleFrom } from "../chats/chats.js";
import { context } from "../agent/harness.js";
import { checkTiming, makeSchedule, newScheduleId, nextRunAfter, saveSchedules } from "../chats/schedule.js";
import { sendResult } from "./errors.js";
import type { WsHandler } from "./session.js";

export const handleSchedules: WsHandler<"schedule.list"> = async (ctx, socket, msg) => {
	socket.send(socket.schedulesPayload());
};

// Review fix (Arch F PR3 full-branch review): success paths also send a direct
// sendResult(socket, true) AFTER the broadcast. The broadcast carries the UI update to
// every client but is unstamped raw JSON, so without a direct reply the sender's
// wsRequester promise never settles and hangs to its 30s timeout (the same class as
// the router stamp-all fix). The client routes an ok:true result with no error as a
// no-op (settle at the head of handleMessage only).
export const handleScheduleAdd: WsHandler<"schedule.add"> = async (ctx, socket, msg) => {
	const content = typeof msg.content === "string" ? msg.content.trim() : "";
	if (!content) return sendResult(socket, false, { error: "Schedule prompt must not be empty." });
	const problem = msg.timing ? checkTiming(msg.timing) : "Schedule timing is missing.";
	if (problem) return sendResult(socket, false, { error: problem });
	const chatId = msg.chatId !== undefined ? String(msg.chatId) : String(socket.active.id);
	const conv = await ctx.harness.conversation(chatId as unknown as ConversationId, context);
	if (!conv) return sendResult(socket, false, { error: "Chat not found." });
	const now = Date.now();
	const rec = makeSchedule({ id: newScheduleId(now), title: typeof msg.title === "string" && msg.title.trim() ? msg.title.trim().slice(0, 80) : titleFrom(content), chatId, content, timing: msg.timing }, now);
	// Persist the candidate list first: if the save throws, the record never enters the in-memory list
	// (where the next successful save would otherwise write it despite the reported failure).
	saveSchedules(ctx.config.dataDir, [...ctx.schedules, rec]);
	ctx.schedules.push(rec);
	socket.broadcastSchedules();
	sendResult(socket, true);
};

export const handleScheduleDelete: WsHandler<"schedule.delete"> = async (ctx, socket, msg) => {
	// Persist first: on a save failure the record stays in memory (a mutated-then-unsaved delete would
	// resurrect the schedule on restart while this process reports it gone).
	const nextSchedules = ctx.schedules.filter((r) => r.id !== msg.id);
	saveSchedules(ctx.config.dataDir, nextSchedules);
	ctx.schedules = nextSchedules;
	socket.broadcastSchedules();
	sendResult(socket, true);
};

export const handleScheduleToggle: WsHandler<"schedule.toggle"> = async (ctx, socket, msg) => {
	const rec = ctx.schedules.find((r) => r.id === msg.id);
	if (!rec) return sendResult(socket, false, { error: "Schedule not found." });
	const wasPaused = rec.paused;
	const previousNextRunAt = rec.nextRunAt;
	rec.paused = !rec.paused;
	// Resuming skips stale occurrences: the next run is the first one after now.
	if (!rec.paused) rec.nextRunAt = nextRunAfter(rec.timing, rec.createdAt, Date.now());
	// The record is the in-memory source, so a failed save rolls the mutation back (no divergence
	// between what this process shows and what a restart would load); the throw reaches the router.
	try {
		saveSchedules(ctx.config.dataDir, ctx.schedules);
	} catch (error) {
		rec.paused = wasPaused;
		rec.nextRunAt = previousNextRunAt;
		throw error;
	}
	socket.broadcastSchedules();
	sendResult(socket, true);
};

export const handleScheduleRun: WsHandler<"schedule.run"> = async (ctx, socket, msg) => {
	const rec = ctx.schedules.find((r) => r.id === msg.id);
	if (!rec) return sendResult(socket, false, { error: "Schedule not found." });
	// Durable intent first: lastRunAt is persisted BEFORE the prompt submits, so a crash between submit
	// and the outcome save cannot silently re-run. If that save fails, nothing submits (the throw reaches
	// the router's generic failure reply) and lastRunAt rolls back in memory. The submit itself is
	// irreversible, so a failed outcome save afterwards still replies success (the run happened) and
	// logs loudly instead of pretending otherwise.
	const previousLastRunAt = rec.lastRunAt;
	rec.lastRunAt = Date.now();
	try {
		saveSchedules(ctx.config.dataDir, ctx.schedules);
	} catch (error) {
		if (previousLastRunAt === undefined) delete rec.lastRunAt;
		else rec.lastRunAt = previousLastRunAt;
		throw error;
	}
	rec.lastOutcome = await socket.submitSchedulePrompt(rec, `sched-${rec.id}-run-${Date.now()}`);
	try {
		saveSchedules(ctx.config.dataDir, ctx.schedules);
	} catch (error) {
		console.error(`schedule run: could not persist outcome for ${rec.id} after submitting:`, error);
	}
	socket.broadcastSchedules();
	sendResult(socket, true);
};
