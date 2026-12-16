// Transcript text for the turn-limit progress check. Pure functions, so tests can load this file without a browser.

export const TURN_LIMIT_CHECK_KIND = "turn-limit-check";
export const TURN_LIMIT_MARK = "[Turn limit]";

// The entry a turn-limit check writes: { verdict, reason?, notes?, continues, maxContinues }.
// Returns the line to show, or null.
export function turnLimitLine(entry) {
	if (!entry || entry.kind !== TURN_LIMIT_CHECK_KIND) return null;
	const data = entry.data ?? {};
	const rounds = `(${data.continues ?? "?"} of ${data.maxContinues ?? "?"} extra rounds used)`;
	switch (data.verdict) {
		case "progressing":
			return `Tool-round limit reached. The progress check said the task is progressing, so it continues ${rounds}.${data.notes ? `\n${data.notes}` : ""}`;
		case "finish":
			return `Tool-round limit reached. The progress check said the task looks complete, so one last round was asked for the final answer ${rounds}.`;
		case "stuck":
			return `Stopped at the tool-round limit. Progress check: ${data.reason ?? "the task looks stuck."} Send a message to continue.`;
		case "deterministic":
			return `Stopped at the tool-round limit. The work looked stuck (${data.reason ?? "repeated or failing tool calls"}), so it was not continued. Send a message to continue.`;
		case "cap":
			return `Stopped at the tool-round limit, and the keep-going limit was reached ${rounds}. Send a message to continue.`;
		case "error":
			return `Stopped at the tool-round limit. ${data.reason ?? "The progress check could not run."} Send a message to continue.`;
		case "superseded":
			return `Stopped at the tool-round limit. ${data.reason ?? "The run was not continued."} Send a message to continue.`;
		default:
			return "Stopped at the tool-round limit.";
	}
}

// The user message a turn-limit resume sends. Hidden from the transcript; the check line shows instead.
export function isTurnLimitContinuation(entry) {
	const msg = Array.isArray(entry?.model) ? entry.model[0] : undefined;
	if (entry?.kind !== "pi.user" || msg?.role !== "user") return false;
	const text = typeof msg.content === "string" ? msg.content : (msg.content ?? []).map((b) => (b.type === "text" ? b.text : "")).join("");
	return text.startsWith(TURN_LIMIT_MARK);
}
