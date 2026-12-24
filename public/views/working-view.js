// Browser side of the working indicator. Pure helpers, so tests can load this file without a browser.
// The server sends `working` (a label string, or null when idle) with every view, computed from pi.live.run.
// The page only shows or hides the indicator from that label; there is no local timer or optimistic flag,
// so it cannot stay on after the run ends, is aborted, or the chat switches.
// For the sidebar (SWI): the server tracks every chat's label the same way and sends it on each chat row
// (`working`) plus a `chats-working` message ({id: label}) whenever any chat flips idle<->working. The
// helpers below read those maps; they never invent state of their own.

export const WORKING_FALLBACK = "Working…";

// The text to show for a server working label. Anything that is not a non-empty string means idle.
export function workingText(label) {
	return typeof label === "string" && label.trim() ? label : null;
}

// The detail text for the active tool, or null when there is no usable detail to show.
export function workingDetailText(detail) {
	if (!detail || typeof detail !== "object") return null;
	if (typeof detail.text !== "string" || !detail.text.trim()) return null;
	return detail.truncated === true ? detail.text + "\n… (truncated)" : detail.text;
}

// The working label for one chat id from a server working map ({id: label} from `chats-working`, or the
// map built by workingByIdFromChats). Ids arrive as JSON object keys (strings); a Map with numeric keys
// is accepted too. Anything unusable is null (idle).
export function workingLabelFor(workingById, id) {
	if (!workingById || id === undefined || id === null) return null;
	const value = workingById instanceof Map ? (workingById.get(id) ?? workingById.get(String(id))) : workingById[String(id)] ?? workingById[id];
	return typeof value === "string" && value.trim() ? value : null;
}

// The working map implied by a `chats` message: chat id -> label for rows the server marked working.
export function workingByIdFromChats(chats) {
	const out = {};
	if (!Array.isArray(chats)) return out;
	for (const c of chats) {
		if (!c || typeof c !== "object") continue;
		const label = workingText(c.working);
		if (label && c.id !== undefined && c.id !== null) out[String(c.id)] = label;
	}
	return out;
}

// The working chats in one sidebar group, as chat objects. A group from groupByFolder carries
// [chat, isChild] pairs (orderChats), not bare chats — reading .id off a pair finds nothing, which
// is why a collapsed folder used to show no dot. Plain chat objects are tolerated too (tests, folderHasWorking callers).
export function folderWorkingChats(groupChats, workingById) {
	if (!Array.isArray(groupChats)) return [];
	const out = [];
	for (const entry of groupChats) {
		const c = Array.isArray(entry) ? entry[0] : entry;
		if (c && typeof c === "object" && workingLabelFor(workingById, c.id)) out.push(c);
	}
	return out;
}

// True when any chat in a list is working (used for the folder-header dot when the working chat itself
// is hidden by a collapsed folder or the preview limit — the row is not rendered, so mark the folder).
export function folderHasWorking(chats, workingById) {
	return folderWorkingChats(chats, workingById).length > 0;
}

// FSPIN1: the chats in one folder group with a pending question/push, as chat objects
// ([chat, isChild] pairs or plain chats, like folderWorkingChats). The open chat is INCLUDED:
// a waiting chat blinks even when it is in focus (user request 2026-12-10), so it takes
// precedence over the working spinner at row and folder level alike.
export function folderAttentionChats(groupChats, attentionById) {
	if (!Array.isArray(groupChats)) return [];
	const out = [];
	for (const entry of groupChats) {
		const c = Array.isArray(entry) ? entry[0] : entry;
		if (!c || typeof c !== "object") continue;
		if (attentionLabelFor(attentionById, c.id)) out.push(c);
	}
	return out;
}

// FSPIN1: ONE aggregated folder-header state across all chats in the folder: "attention"
// when any chat waits for the user's input (blinking dot, takes precedence, open chat
// included), else "working" when any chat is working (spinning ring), else null.
export function folderActivityState(groupChats, workingById, attentionById) {
	if (folderAttentionChats(groupChats, attentionById).length) return "attention";
	if (folderWorkingChats(groupChats, workingById).length) return "working";
	return null;
}

// FOLDER-UNREAD (owner 2026-12-24): label for a chat unread flag (appState.unreadById, true
// values keyed by string id), or null. Maps with numeric keys are accepted too, mirroring
// failedLabelFor; anything unusable is null (no unread marker).
export function unreadLabelFor(unreadById, id) {
	if (!unreadById || typeof unreadById !== "object" || id === undefined || id === null) return null;
	if (unreadById instanceof Map) {
		const value = unreadById.get(id) ?? unreadById.get(String(id));
		return value ? "Unread" : null;
	}
	const key = Object.prototype.hasOwnProperty.call(unreadById, String(id)) ? String(id) : id;
	if (!Object.prototype.hasOwnProperty.call(unreadById, key)) return null;
	return unreadById[key] ? "Unread" : null;
}

// FOLDER-ACTIVITY (owner 2026-12-24): one entry PER affected chat in a folder group, in group
// order: {chat, kind, label} with kind "attention" when the chat waits on the user, else
// "working" when it is working, else "unread" when the chat has an unread flag (FOLDER-UNREAD). Per-chat precedence mirrors the chat rows (a parked chat is
// usually still labelled working, but shows its attention marker); unlike folderActivityState
// the precedence is per chat, never folder-wide. [chat, isChild] pairs or plain chats. Failed chats are deliberately NOT aggregated here yet (pre-existing omission extended knowingly: a failed+unread chat reads Unread on the collapsed row until expanded). The unread tier also relies on the caller invariant that the open chat flag is cleared on open (app.js) and flip-marking excludes the open chat, mirroring the chat rows open-chat exclusion.
export function folderActivityChats(groupChats, workingById, attentionById, unreadById) {
	if (!Array.isArray(groupChats)) return [];
	const out = [];
	for (const entry of groupChats) {
		const c = Array.isArray(entry) ? entry[0] : entry;
		if (!c || typeof c !== "object") continue;
		const attention = attentionLabelFor(attentionById, c.id);
		if (attention) {
			out.push({ chat: c, kind: "attention", label: attention });
			continue;
		}
		const working = workingLabelFor(workingById, c.id);
		if (working) {
			out.push({ chat: c, kind: "working", label: working });
			continue;
		}
		const unread = unreadLabelFor(unreadById, c.id);
		if (unread) out.push({ chat: c, kind: "unread", label: unread });
	}
	return out;
}

// QN1: label for a chat's pending-attention entry (parked question/push from the server attention
// map), or null when nothing is waiting. The entry shape is { questions: [...], pushes: [...] };
// `true` is tolerated as a bare waiting flag. Odd shapes never throw.
export function attentionLabelFor(attentionById, id) {
	if (!attentionById || typeof attentionById !== "object") return null;
	const entry = attentionById instanceof Map
		? (attentionById.get(id) ?? attentionById.get(String(id)))
		: attentionById[String(id)];
	if (entry === true) return "Waiting for your input";
	if (!entry || typeof entry !== "object") return null;
	if (Array.isArray(entry.questions) && entry.questions.length) return "Waiting for your answer";
	if (Array.isArray(entry.pushes) && entry.pushes.length) return "Waiting for your approval";
	return null;
}

// Card 4D: a chat's last-run failure notice from a server failed map ({id: message} from
// `chats-working`, or the map built by failedByIdFromChats). Maps with numeric keys are accepted
// too. Anything unusable is null (no failed marker).
export function failedLabelFor(failedById, id) {
	if (!failedById || id === undefined || id === null) return null;
	const value = failedById instanceof Map ? (failedById.get(id) ?? failedById.get(String(id))) : failedById[String(id)] ?? failedById[id];
	return typeof value === "string" && value.trim() ? value : null;
}

// The failed map implied by a `chats` message: chat id -> failure notice for rows the server marked failed.
export function failedByIdFromChats(chats) {
	const out = {};
	if (!Array.isArray(chats)) return out;
	for (const c of chats) {
		if (!c || typeof c !== "object") continue;
		const failed = failedLabelFor({ [String(c.id)]: c.failed }, c.id);
		if (failed && c.id !== undefined && c.id !== null) out[String(c.id)] = failed;
	}
	return out;
}

// Card 4D: absolute date for a chat-activity timestamp, as a deterministic UTC ISO date
// (YYYY-MM-DD), or "" when the timestamp is unusable. Used as the chat-time title.
export function formatAbsoluteDate(updatedAt) {
	if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return "";
	const date = new Date(updatedAt);
	return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

// Card 4D: relative sidebar time for a chat-activity timestamp: "just now" (<60s), "Nm" (<60m),
// "Nh" (<24h), "Nd" (<7d), else the absolute ISO date. Null/invalid timestamps yield "". `now`
// is injectable so the helper stays pure; a future timestamp reads as "just now".
export function formatRelativeTime(updatedAt, now) {
	if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return "";
	const nowMs = typeof now === "number" && Number.isFinite(now) ? now : Date.now();
	const diff = nowMs - updatedAt;
	if (diff < 60_000) return "just now";
	if (diff < 60 * 60_000) return `${Math.floor(diff / 60_000)}m`;
	if (diff < 24 * 60 * 60_000) return `${Math.floor(diff / (60 * 60_000))}h`;
	if (diff < 7 * 24 * 60 * 60_000) return `${Math.floor(diff / (24 * 60 * 60_000))}d`;
	return formatAbsoluteDate(updatedAt);
}

// UNREAD1: ids (as strings) that finished working between two working maps — working in `prevById`,
// idle in `nextById` — excluding the currently open chat. The browser marks those unread (their run
// ended while the person was looking elsewhere); opening a chat clears it. Odd shapes yield [].
export function unreadIdsFromWorkingFlip(prevById, nextById, openId) {
	if (!prevById || typeof prevById !== "object") return [];
	const ids = prevById instanceof Map ? [...prevById.keys()] : Object.keys(prevById);
	const out = [];
	for (const rawId of ids) {
		const id = String(rawId);
		if (openId !== null && openId !== undefined && id === String(openId)) continue;
		if (workingLabelFor(prevById, rawId) && !workingLabelFor(nextById, rawId)) out.push(id);
	}
	return out;
}
