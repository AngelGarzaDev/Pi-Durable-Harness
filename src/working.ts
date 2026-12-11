// Whether the agent is working, and what it is doing, from the conversation's live document ("pi.live").
// Pi Durable keeps `pi.live.run` present exactly while a run is busy (also while a run that answered runs its
// afterRun tasks), so the browser indicator is driven by the server view and cannot get stuck after an abort,
// an error, a disconnect, or a chat switch. No optimistic local flag is used on purpose.

type LiveDoc = {
	run?: { afterRun?: unknown; yield?: unknown } | null;
	generation?: { retry?: unknown; deferred?: unknown; message?: unknown } | null;
	tools?: Array<{ name?: unknown; status?: unknown }> | null;
	compactions?: unknown[] | null;
};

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
