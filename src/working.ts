// Whether the agent is working, and what it is doing, from the conversation's live document ("pi.live").
// Pi Durable keeps `pi.live.run` present exactly while a run is busy (also while a run that answered runs its
// afterRun tasks), so the browser indicator is driven by the server view and cannot get stuck after an abort,
// an error, a disconnect, or a chat switch. No optimistic local flag is used on purpose.

type LiveDoc = {
	run?: { afterRun?: unknown; yield?: unknown } | null;
	generation?: { retry?: unknown; deferred?: unknown; message?: unknown } | null;
	tools?: Array<{ name?: unknown; status?: unknown; details?: unknown }> | null;
	compactions?: unknown[] | null;
};

/** One delegate call parked or running in this chat (a subagent at work). Shapes are defensive: details come from the delegate tool (src/delegate/tool.ts), but an odd slot yields nulls, never a throw. */
export interface RunningSubagent {
	role: string | null;
	task: string | null;
	childId: string | null;
	status: string;
}

const SUBAGENT_ROLES = ["reviewer", "researcher", "planner", "oracle"];
const ACTIVE_TOOL_STATUSES = ["pending", "running", "sleeping", "waiting"];

function oneLineTask(text: unknown): string | null {
	if (typeof text !== "string") return null;
	const flat = text.replace(/\s+/g, " ").trim();
	if (!flat) return null;
	return flat.length > 120 ? flat.slice(0, 119).trimEnd() + "…" : flat;
}

/** The subagents this chat is currently waiting on: active `delegate` tool slots in pi.live, with the role/task/child chat the delegate tool recorded in its details. Empty when no delegate call is active (the ordinary case, and every shape oddity). */
export function runningSubagents(docs: Record<string, unknown> | undefined): RunningSubagent[] {
	const doc = live(docs);
	if (!doc || !Array.isArray(doc.tools)) return [];
	const out: RunningSubagent[] = [];
	for (const t of doc.tools) {
		if (!t || typeof t !== "object" || t.name !== "delegate") continue;
		const status = String(t.status ?? "");
		if (!ACTIVE_TOOL_STATUSES.includes(status)) continue;
		const d = t.details && typeof t.details === "object" ? (t.details as { agent?: unknown; task?: unknown; conversationId?: unknown }) : {};
		const childId = typeof d.conversationId === "number" || typeof d.conversationId === "string" ? String(d.conversationId) : null;
		out.push({
			role: typeof d.agent === "string" && SUBAGENT_ROLES.includes(d.agent) ? d.agent : null,
			task: oneLineTask(d.task),
			childId: childId && /^\d{1,20}$/.test(childId) ? childId : null,
			status,
		});
	}
	return out;
}

function subagentsLabel(subs: RunningSubagent[]): string {
	const name = (s: RunningSubagent) => (s.role ? `subagent (${s.role})` : "subagent");
	if (subs.length === 1) {
		const task = subs[0].task ? ` — ${subs[0].task}` : "";
		return `Working… ${name(subs[0])} running${task}`;
	}
	const named = subs.slice(0, 3).map(name).join(", ");
	const more = subs.length > 3 ? ` and ${subs.length - 3} more` : "";
	return `Working… ${subs.length} subagents running (${named}${more})`;
}

function live(docs: Record<string, unknown> | undefined): LiveDoc | undefined {
	const doc = docs?.["pi.live"];
	return doc && typeof doc === "object" ? (doc as LiveDoc) : undefined;
}

/** True while a run (or a live compaction) is in progress. */
export function isWorking(docs: Record<string, unknown> | undefined): boolean {
	const doc = live(docs);
	if (!doc) return false;
	if (doc.run) return true;
	return Array.isArray(doc.compactions) && doc.compactions.length > 0;
}

/**
 * Short label for the working indicator, or null when idle. Defensive about shapes: docs come from the harness
 * as JSON, and a missing or odd field falls back to a plain "Working…".
 */
export function workingLabel(docs: Record<string, unknown> | undefined): string | null {
	const doc = live(docs);
	if (!doc) return null;
	if (doc.run) {
		// A parked/running delegate call is a subagent at work: name it (role, task, count) instead of
		// the raw tool name, so it is obvious whose work the chat is waiting on. It wins over other
		// active tools for the same reason — a delegate in the same block as other calls is still the
		// long pole the user is waiting for.
		const subs = runningSubagents(docs);
		if (subs.length) return subagentsLabel(subs);
		const active = (Array.isArray(doc.tools) ? doc.tools : []).find(
			(t) => ["pending", "running", "sleeping", "waiting"].includes(String(t?.status)),
		);
		if (active && typeof active.name === "string" && active.name) {
			return active.status === "sleeping" || active.status === "waiting"
				? `Working… waiting on ${active.name}`
				: `Working… running ${active.name}`;
		}
		const gen = doc.generation;
		if (gen?.retry) return "Working… retrying after an error";
		if (gen?.deferred) return "Working… waiting for the model";
		if (gen?.message) return "Working… writing the answer";
		if (doc.run.yield) return "Working… checking the answer";
		if (doc.run.afterRun) return "Working… finishing up";
		if (gen) return "Working… waiting for Claude";
		return "Working…";
	}
	if (Array.isArray(doc.compactions) && doc.compactions.length > 0) return "Working… compacting";
	return null;
}

/**
 * Working label from a bare pi.live document (the LiveDoc value), for callers that watch the document directly
 * instead of a whole conversation view. Same result as workingLabel({ "pi.live": live }); a missing or
 * non-object live doc is idle. Label non-null is exactly isWorking, so callers can edge-detect on the label.
 */
export function workingLabelFromLive(live: unknown): string | null {
	return workingLabel({ "pi.live": live });
}
