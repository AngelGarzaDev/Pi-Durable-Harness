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
	ctx.schedules.push(rec);
	saveSchedules(ctx.config.dataDir, ctx.schedules);
	socket.broadcastSchedules();
	sendResult(socket, true);
};

export const handleScheduleDelete: WsHandler<"schedule.delete"> = async (ctx, socket, msg) => {
	ctx.schedules = ctx.schedules.filter((r) => r.id !== msg.id);
	saveSchedules(ctx.config.dataDir, ctx.schedules);
	socket.broadcastSchedules();
	sendResult(socket, true);
};

export const handleScheduleToggle: WsHandler<"schedule.toggle"> = async (ctx, socket, msg) => {
	const rec = ctx.schedules.find((r) => r.id === msg.id);
	if (!rec) return sendResult(socket, false, { error: "Schedule not found." });
	rec.paused = !rec.paused;
	// Resuming skips stale occurrences: the next run is the first one after now.
	if (!rec.paused) rec.nextRunAt = nextRunAfter(rec.timing, rec.createdAt, Date.now());
	saveSchedules(ctx.config.dataDir, ctx.schedules);
	socket.broadcastSchedules();
	sendResult(socket, true);
};

export const handleScheduleRun: WsHandler<"schedule.run"> = async (ctx, socket, msg) => {
	const rec = ctx.schedules.find((r) => r.id === msg.id);
	if (!rec) return sendResult(socket, false, { error: "Schedule not found." });
	rec.lastOutcome = await socket.submitSchedulePrompt(rec, `sched-${rec.id}-run-${Date.now()}`);
	rec.lastRunAt = Date.now();
	saveSchedules(ctx.config.dataDir, ctx.schedules);
	socket.broadcastSchedules();
	sendResult(socket, true);
};
