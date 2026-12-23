// Pure helpers for subagent visibility: labelling delegate tool rows in the transcript and the
// running-subagents strip above the composer. The server sends `subagents: [{taskId, conversationId,
// agent, task}]` on every view (sleeping delegate slots, src/delegate/tool.ts runningSubagents), and
// a finished delegate result carries `details {agent, status, conversationId}` on its tool-result
// message. Child chats stay out of the sidebar (decision D7); the way in is the Open button here,
// which sends the existing WS open-by-id message. Everything rendered from these helpers goes through
// textContent in app.js, never HTML.

export const SUBAGENT_TASK_PREVIEW_MAX = 120;

// A delegate call's arguments, as an object or a JSON string (the transcript carries both shapes
// depending on the entry). Returns {agent, task} with whichever string fields are present, or null
// when the arguments cannot be read as a delegate call at all.
export function delegateCallInfo(args) {
	let obj = args;
	if (typeof args === "string") {
		try {
			obj = JSON.parse(args);
		} catch {
			return null;
		}
	}
	if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
	const info = {};
	if (typeof obj.agent === "string" && obj.agent) info.agent = obj.agent;
	if (typeof obj.task === "string" && obj.task) info.task = obj.task;
	if (obj.background === true) info.background = true;
	return info.agent || info.task ? info : null;
}

// A finished delegate result's details (msg.details on the tool-result message), normalised for
// labelling and the Open button. conversationId falls back to the "child chat N" pointer the older
// error/timeout/truncated texts carry, so pre-details transcripts still get a button where the text
// names the child. Returns null when neither details nor text identify a subagent result.
export function delegateResultInfo(details, isError, text) {
	const d = details && typeof details === "object" && !Array.isArray(details) ? details : {};
	let conversationId = null;
	if (typeof d.conversationId === "number" && Number.isFinite(d.conversationId)) conversationId = d.conversationId;
	else if (typeof d.conversationId === "string" && /^\d+$/.test(d.conversationId)) conversationId = Number(d.conversationId);
	else if (typeof text === "string") {
		const m = text.match(/child chat (\d+)/);
		if (m) conversationId = Number(m[1]);
	}
	const agent = typeof d.agent === "string" && d.agent ? d.agent : null;
	const status = typeof d.status === "string" && d.status ? d.status : isError ? "error" : "done";
	if (agent === null && conversationId === null && typeof d.status !== "string") return null;
	return { agent, status, conversationId };
}

export function delegateCallLabel(info) {
	return info?.agent ? `call delegate · ${info.agent}${info.background ? " (background)" : ""}` : "call delegate";
}

export function delegateResultLabel(info) {
	if (!info) return "result delegate";
	const mark = info.status === "done" ? "✓" : info.status === "running" ? "… running" : info.status === "error" ? "✗" : `✗ ${info.status}`;
	return `result delegate${info.agent ? ` · ${info.agent}` : ""} ${mark}`;
}

// The one-line summary of a background delegate's delivered report, and the detector that finds
// one in the transcript. Primary shape: the reporter's entry data (tool.ts stamps
// {delegateReport:{agent,status,runId,conversationId?}} on the pi.user entry it admits), so a
// delivered report renders as a closed subagent row, never as a full user message box. Fallback:
// the anchored "[Background subagent " text prefix the reporter has always used — display-only
// (the server already trusts that prefix when tagging queued reports, steer.ts), so a spoofed
// prefix can at worst relabel a row in this browser, never change what the agent receives.
export function delegateReportLabel(info) {
	const agent = typeof info?.agent === "string" && info.agent ? info.agent : "subagent";
	const raw = typeof info?.status === "string" && info.status ? info.status : "finished";
	return `Subagent ${agent} ${raw === "done" ? "finished" : raw}`;
}

export function delegateReportInfo(entry, text) {
	const data = entry?.data && typeof entry.data === "object" && !Array.isArray(entry.data) ? entry.data : null;
	const d = data?.delegateReport && typeof data.delegateReport === "object" && !Array.isArray(data.delegateReport) ? data.delegateReport : null;
	if (d) {
		const agent = typeof d.agent === "string" && d.agent ? d.agent : null;
		const status = typeof d.status === "string" && d.status ? d.status : null;
		if (agent || status) {
			let conversationId = null;
			if (typeof d.conversationId === "number" && Number.isFinite(d.conversationId)) conversationId = d.conversationId;
			else if (typeof d.conversationId === "string" && /^\d+$/.test(d.conversationId)) conversationId = Number(d.conversationId);
			const runId = typeof d.runId === "string" && d.runId ? d.runId : null;
			const info = { agent, status, runId, conversationId };
			return { ...info, label: delegateReportLabel(info) };
		}
	}
	if (typeof text === "string" && text.startsWith("[Background subagent ")) {
		const m = text.match(/^\[Background subagent ([^\s\]]+) ([^\]]+)\] Run ([^\s.,]+)/);
		if (m) {
			const info = { agent: m[1], status: m[2], runId: m[3], conversationId: null };
			const cm = text.split("\n", 1)[0].match(/child chat (\d+)/); // header line only: the answer body may mention other chats
			if (cm) info.conversationId = Number(cm[1]);
			return { ...info, label: delegateReportLabel(info) };
		}
	}
	return null;
}

// Indentation icon for a running-subagent line above the composer: a double chevron, deliberately
// different from the sidebar's fork prefix (↳ in app.js renderChats) so a subagent line never reads
// as a branched/forked chat. Rendered aria-hidden; the line's text carries the meaning.
export const SUBAGENT_ICON = "»";

// One indented line for a running subagent: role plus the task's first line, capped. The icon
// (SUBAGENT_ICON) marks it as a subagent, so no "Subagent ·" word prefix is repeated in the text.
export function runningSubagentText(item) {
	const agent = typeof item?.agent === "string" && item.agent ? item.agent : "subagent";
	const line = typeof item?.task === "string" ? item.task.split("\n").map((l) => l.trim()).find((l) => l) ?? "" : "";
	const task = line.length > SUBAGENT_TASK_PREVIEW_MAX ? line.slice(0, SUBAGENT_TASK_PREVIEW_MAX - 1) + "…" : line;
	return `${agent} · running${task ? ` — ${task}` : ""}`;
}

// The WS message that opens a subagent's child chat by id, or null when the id cannot name a chat
// (the line/row then shows no Open button at all). Ids are the numeric conversation ids the sidebar
// already sends; a digit string is normalised to the number.
export function openSubagentMessage(conversationId) {
	if (typeof conversationId === "number" && Number.isInteger(conversationId) && conversationId > 0) return { type: "chat.open", conversationId };
	if (typeof conversationId === "string" && /^\d+$/.test(conversationId)) return { type: "chat.open", conversationId: Number(conversationId) };
	return null;
}

// The WS message that cancels a running subagent by its child chat id, or null when the id cannot
// name a chat (the line then shows no Cancel button at all). Same validation as openSubagentMessage.
export function cancelSubagentMessage(conversationId) {
	if (typeof conversationId === "number" && Number.isInteger(conversationId) && conversationId > 0) return { type: "delegate.cancel", conversationId: Number(conversationId) };
	if (typeof conversationId === "string" && /^\d+$/.test(conversationId)) return { type: "delegate.cancel", conversationId: Number(conversationId) };
	return null;
}

// The "N of M subagents running" line for the running-subagents strip, from the server's
// delegateCounts {running, max}; null when either count is not a non-negative integer.
export function subagentCountsText(counts) {
	const running = counts?.running;
	const max = counts?.max;
	if (!Number.isInteger(running) || running < 0 || !Number.isInteger(max) || max < 0) return null;
	return `${running} of ${max} subagents running`;
}
