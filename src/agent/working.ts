// Whether the agent is working, and what it is doing, from the conversation's live document ("pi.live").
// Pi Durable keeps `pi.live.run` present exactly while a run is busy (also while a run that answered runs its
// afterRun tasks), so the browser indicator is driven by the server view and cannot get stuck after an abort,
// an error, a disconnect, or a chat switch. No optimistic local flag is used on purpose.

type LiveDoc = {
	run?: { afterRun?: unknown; yield?: unknown } | null;
	generation?: { retry?: unknown; deferred?: unknown; message?: unknown } | null;
	tools?: Array<{ name?: unknown; status?: unknown; callId?: unknown }> | null;
	// pi.live.nestedTools (pi-durable LiveState): slots of calls a running tool made through
	// executeTool(), in creation order. A codemode script's calls land here, with parentCallId
	// linking a nested slot to the top-level call that made it.
	// NestedToolSlot.arguments is the call's own arguments (JsonObject), set when the slot is created.
	nestedTools?: Array<{ name?: unknown; status?: unknown; callId?: unknown; parentCallId?: unknown; arguments?: unknown }> | null;
	compactions?: unknown[] | null;
};

function live(docs: Record<string, unknown> | undefined): LiveDoc | undefined {
	const doc = docs?.["pi.live"];
	return doc && typeof doc === "object" ? (doc as LiveDoc) : undefined;
}

/**
 * The tool slot the label and the detail describe: null without a run, else the first slot whose status is active
 * (pending, running, sleeping or waiting). Status only; the caller applies its own name test.
 */
function activeTool(doc: LiveDoc): NonNullable<LiveDoc["tools"]>[number] | null {
	if (!doc.run) return null;
	return (Array.isArray(doc.tools) ? doc.tools : []).find(
		(t) => ["pending", "running", "sleeping", "waiting"].includes(String(t?.status)),
	) ?? null;
}

/**
 * The running nested tool under the active codemode call, if any: the first running nestedTools
 * slot (preferring one whose parentCallId / callId prefix ties it to the active call when the
 * slot carries that link). Null for a non-codemode active tool, so other chats are unchanged.
 */
function runningNestedTool(doc: LiveDoc, active: NonNullable<LiveDoc["tools"]>[number]): NonNullable<LiveDoc["nestedTools"]>[number] | null {
	if (active.name !== "codemode") return null;
	const running = (Array.isArray(doc.nestedTools) ? doc.nestedTools : []).filter(
		(t) => t?.status === "running" && typeof t.name === "string" && t.name !== "",
	);
	if (running.length === 0) return null;
	if (typeof active.callId === "string" && active.callId !== "") {
		const tied = running.find(
			(t) => t.parentCallId === active.callId || (typeof t.callId === "string" && t.callId.startsWith(`${active.callId}/`)),
		);
		if (tied) return tied;
	}
	return running[0] ?? null;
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
		const active = activeTool(doc);
		if (active && typeof active.name === "string" && active.name) {
			const nested = runningNestedTool(doc, active);
			const nestedSuffix = nested && typeof nested.name === "string" ? ` · ${nested.name}` : "";
			return active.status === "sleeping" || active.status === "waiting"
				? `Working… waiting on ${active.name}${nestedSuffix}`
				: `Working… running ${active.name}${nestedSuffix}`;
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

/** Longest working detail text, in code points, before the cut (the cut sets truncated). */
const DETAIL_MAX_CODE_POINTS = 4000;

/** The tool call in progress, with the command or arguments the model asked for in it (not necessarily what ran). */
export type WorkingDetail = { callId: string; name: string; status: string; text: string; truncated: boolean };

/**
 * A running nested call's own arguments as display text: a bash command raw, anything else pretty JSON.
 * Null when the slot carries no usable object arguments — the caller then keeps the name-only format.
 */
function nestedArgumentsText(nested: NonNullable<LiveDoc["nestedTools"]>[number]): string | null {
	const args: unknown = nested.arguments;
	if (!args || typeof args !== "object" || Array.isArray(args)) return null;
	const command = (args as { command?: unknown }).command;
	if (nested.name === "bash" && typeof command === "string" && command.trim()) return command;
	try {
		return JSON.stringify(args, null, 2);
	} catch {
		return null;
	}
}

type ToolCallBlock = { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown; argumentsError?: unknown };

/**
 * The first toolCall block with this id in the newest assistant entry that has one. Entries are oldest first, so the
 * scan runs from the end. Only pi.assistant entries whose message has role "assistant" and an array content count.
 */
function findToolCall(entries: readonly unknown[] | undefined, callId: string): ToolCallBlock | null {
	if (!Array.isArray(entries)) return null;
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry: unknown = entries[i];
		if (!entry || typeof entry !== "object") continue;
		const { kind, model } = entry as { kind?: unknown; model?: unknown };
		if (kind !== "pi.assistant" || !Array.isArray(model)) continue;
		const message: unknown = model[0];
		if (!message || typeof message !== "object") continue;
		const { role, content } = message as { role?: unknown; content?: unknown };
		if (role !== "assistant" || !Array.isArray(content)) continue;
		for (const block of content) {
			if (!block || typeof block !== "object") continue;
			const candidate = block as ToolCallBlock;
			if (candidate.type === "toolCall" && candidate.id === callId) return candidate;
		}
	}
	return null;
}

/**
 * The detail for the active tool: the bash command, or the JSON arguments, that the model asked for. Null when no
 * tool is active, its name or callId is not a non-empty string, no assistant entry holds the call, or a bash command
 * is blank. An argumentsError replaces the text.
 */
export function workingToolDetail(
	docs: Record<string, unknown> | undefined,
	entries: readonly unknown[] | undefined,
): WorkingDetail | null {
	const doc = live(docs);
	if (!doc) return null;
	const tool = activeTool(doc);
	if (!tool) return null;
	const name = tool.name;
	if (typeof name !== "string" || !name) return null;
	const callId = tool.callId;
	if (typeof callId !== "string" || !callId) return null;
	const block = findToolCall(entries, callId);
	if (!block) return null;

	const args = block.arguments;
	const command = args && typeof args === "object" ? (args as { command?: unknown }).command : undefined;
	let text: string;
	if (typeof block.argumentsError === "string" && block.argumentsError) {
		text = `(arguments could not be read: ${block.argumentsError})`;
	} else if (block.name === "bash" && typeof command === "string") {
		if (!command.trim()) return null;
		text = command;
	} else {
		text = JSON.stringify(args ?? {}, null, 2);
	}
	const nested = runningNestedTool(doc, tool);
	if (nested && typeof nested.name === "string") {
		// The nested call's own arguments come first (EVERYTHING-OPEN WORK-1): what is executing
		// right now, ahead of the whole codemode script, so the 4,000-code-point cut below
		// trims the script tail before it can ever reach the nested action.
		const nestedArgs = nestedArgumentsText(nested);
		text = nestedArgs ? `Running nested tool: ${nested.name}\n${nestedArgs}\n${text}` : `Running nested tool: ${nested.name}\n${text}`;
	}

	const points = Array.from(text);
	const truncated = points.length > DETAIL_MAX_CODE_POINTS;
	if (truncated) text = points.slice(0, DETAIL_MAX_CODE_POINTS).join("");
	return { callId, name, status: String(tool.status), text, truncated };
}
