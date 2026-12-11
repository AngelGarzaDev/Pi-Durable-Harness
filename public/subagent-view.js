// Subagent (delegate) labelling for the transcript and the running strip. Pure helpers, so tests
// can load this file without a browser. The server sends the running list (`subagents` on each
// view) and the opened chat's subagent info (`subagent` on the open message); the transcript
// itself carries everything else: a delegate call's arguments ({agent, task}) and a delegate
// result's details ({agent, status, conversationId} — see src/delegate/tool.ts). Ordinary tool
// calls/results are untouched: these helpers only recognise the delegate tool.

export const SUBAGENT_TOOL_NAME = "delegate";
export const SUBAGENT_ROLES = ["reviewer", "researcher", "planner", "oracle"];

/** One trimmed line of text, whitespace collapsed and cut to max chars (with an ellipsis). */
export function oneLine(text, max = 120) {
	const flat = String(text ?? "").replace(/\s+/g, " ").trim();
	return flat.length > max ? flat.slice(0, max - 1).trimEnd() + "…" : flat;
}

/** A known delegate role, or null. Unknown role strings never reach a badge (they may be model input). */
export function subagentRole(value) {
	return typeof value === "string" && SUBAGENT_ROLES.includes(value) ? value : null;
}

/** A child conversation id as the server sends it (number or numeric string), or null. */
export function subagentChildId(value) {
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	if (typeof value === "string" && /^\d{1,20}$/.test(value)) return value;
	return null;
}

function cleanStatus(value) {
	return typeof value === "string" && /^[a-z][a-z0-9_]{0,29}$/.test(value) ? value : null;
}

/**
 * What a delegate tool call in the transcript was about: {role, taskLine} from its arguments
 * ({agent, task}). Null fields mean the shape was not the expected one.
 */
export function delegateCallInfo(args) {
	if (!args || typeof args !== "object") return { role: null, taskLine: "" };
	return { role: subagentRole(args.agent), taskLine: oneLine(args.task) };
}

/**
 * What a delegate tool result came back as: {role, status, childId} from the result message's
 * details (the delegate tool's structuredOutput). Tolerates a missing/odd shape as all-null.
 */
export function delegateResultInfo(details) {
	if (!details || typeof details !== "object") return { role: null, status: null, childId: null };
	return {
		role: subagentRole(details.agent),
		status: cleanStatus(details.status),
		childId: subagentChildId(details.conversationId),
	};
}

/** Badge on a delegate call row, e.g. "SUBAGENT · researcher". */
export function subagentCallBadge(info) {
	return info?.role ? `SUBAGENT · ${info.role}` : "SUBAGENT";
}

/** Badge on a delegate result row, e.g. "SUBAGENT · researcher · done · chat 42". */
export function subagentResultBadge(info) {
	const parts = ["SUBAGENT"];
	if (info?.role) parts.push(info.role);
	if (info?.status) parts.push(info.status);
	if (info?.childId) parts.push(`chat ${info.childId}`);
	return parts.join(" · ");
}

/** One line of the running-subagents strip for one running subagent {role, task, childId}. */
export function runningSubagentLine(s) {
	const who = s?.role ? `subagent (${s.role})` : "subagent";
	const task = oneLine(s?.task);
	return task ? `${who} running — ${task}` : `${who} running`;
}

/** Banner text inside a child chat: whose turns these are, in one sentence. */
export function subagentBannerText(info) {
	const who = subagentRole(info?.role) ? ` (${subagentRole(info.role)})` : "";
	return `This is a subagent chat${who} — everything below is the subagent working on the task a parent chat delegated to it, not the parent chat itself. It cannot create subagents of its own.`;
}
