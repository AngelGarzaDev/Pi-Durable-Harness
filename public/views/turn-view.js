// Turn dividers (WA-2): pure numbering/meta helpers for the divider blocks render() inserts
// before each user entry, and the pinned turn bar above the transcript.
// EntryRecord carries no time field in the installed pi-durable types (id/conversationId/kind/
// model/data/head/edits/byTaskId), so dividers show number, steps, edited files and PR only.
import { targetOf } from "./run-view.js";

// TURN-FIX: only your own messages start a turn. User items tagged kind "you" or "spoken"
// (kindForUser in kind-view.js) do; delivered background-subagent reports (kind "subagent",
// #597) and steers (kind "steer", WA-FIX #595) join the current turn instead, so they get no
// divider, no number and no jump-rail tick. A present non-user cls never starts a turn.
export function startsTurn(item) {
	if (!item || typeof item !== "object") return false;
	if (item.cls !== undefined && item.cls !== "user") return false;
	return item.kind === "you" || item.kind === "spoken";
}

export function turnFirstLine(text) {
	const line =
		String(text ?? "")
			.split("\n")
			.map((s) => s.trim())
			.find(Boolean) ?? "";
	return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

const PR_PATTERNS = [/github\.com\/[^\s/]+\/[^\s/]+\/pull\/(\d+)/, /\bpull request #(\d+)\b/i, /\bPR #(\d+)\b/, /pulls\/(\d+)/];

export function turnPrNumber(texts) {
	for (const t of texts ?? []) {
		const s = String(t ?? "");
		for (const re of PR_PATTERNS) {
			const m = s.match(re);
			if (m) return Number(m[1]);
		}
	}
	return null;
}

export function summarizeTurn(toolItems) {
	const list = Array.isArray(toolItems) ? toolItems : [];
	const steps = list.filter((it) => it?.cls === "tool-call").length;
	const files = [];
	const seen = new Set();
	for (const it of list) {
		if (it?.tool !== "edit" && it?.tool !== "write") continue;
		const p = targetOf(it.args);
		if (p && !seen.has(p)) {
			seen.add(p);
			files.push(p);
		}
	}
	const pr = turnPrNumber(list.filter((it) => it?.cls === "tool-result" || it?.cls === "tool-error").map((it) => it.text));
	return { steps, files, pr };
}

export function formatTurnHead({ number = null, steps = 0, files = [], pr = null } = {}) {
	const parts = [number === null || number === undefined ? "TURN" : `TURN ${number}`];
	if (steps > 0) parts.push(`${steps} step${steps === 1 ? "" : "s"}`);
	if (files.length) {
		const shown = files.slice(0, 3).join(", ");
		parts.push(`edited ${shown}${files.length > 3 ? ` +${files.length - 3} more` : ""}`);
	}
	if (pr) parts.push(`#${pr}`);
	return parts.join(" · ");
}
