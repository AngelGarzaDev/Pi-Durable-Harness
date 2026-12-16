// Pure decision helper for browser notifications (BN): notify when the agent needs the user (a new
// ask_user question or a new github_push approval) while the user is not looking at this chat. The caller
// (app.js) owns the side effects (Notification constructor, the settings toggle, pruning); everything
// decidable from data lives here so it is unit-testable without a browser.
//
// Rules (BN1 decision, docs/agents/NOTES.md): both the settings pref (enabled) and Notification permission
// "granted" are required; never notify while the tab is visible AND focused AND the pending items
// belong to the chat being viewed (isOpenChat, default true for the open-chat view stream); QN1
// background chats pass isOpenChat:false, so they notify even while another chat is focused — the
// user is not looking at that chat. One notification per pending key per page session
// (alreadyNotified), with the key forgotten when it leaves the pending lists (see liveKeys).

export const NOTIFY_BODY_MAX = 140;
export const NOTIFY_DEFAULT_TITLE = "Pi Durable";

// How long a notification stays on screen before app.js closes it, per kind (user request
// 2026-12-10: an awaiting-response alert stays 1 minute). A future notification kind gets its
// own entry here; unknown kinds fall back to the default. The browser/OS may still dismiss a
// notification sooner (its own timeouts) — this only guarantees close() after the duration.
export const NOTIFY_DURATIONS_MS = { question: 60_000, push: 60_000 };
export const NOTIFY_DEFAULT_DURATION_MS = 60_000;

export function durationForKind(kind) {
	const ms = NOTIFY_DURATIONS_MS[kind];
	return Number.isFinite(ms) && ms > 0 ? ms : NOTIFY_DEFAULT_DURATION_MS;
}

export function truncateBody(text) {
	if (typeof text !== "string") return "";
	if (text.length <= NOTIFY_BODY_MAX) return text;
	return text.slice(0, NOTIFY_BODY_MAX - 1) + "…";
}

function dedupeKey(kind, key) {
	return `${kind}:${key}`;
}

/** Dedupe keys (`q:<key>` / `p:<key>`) for everything currently pending; used to forget departed keys. */
export function liveKeys(questions, pushes) {
	const out = new Set();
	for (const [kind, list] of [["q", questions], ["p", pushes]]) {
		if (!Array.isArray(list)) continue;
		for (const item of list) {
			if (item && typeof item === "object" && typeof item.key === "string" && item.key !== "") out.add(dedupeKey(kind, item.key));
		}
	}
	return out;
}

/** Dedupe keys for every pending item in a server attention map ({chatId: {questions, pushes}}). */
export function attentionLiveKeys(attentionById) {
	const out = new Set();
	if (!attentionById || typeof attentionById !== "object") return out;
	const entries = attentionById instanceof Map ? attentionById.values() : Object.values(attentionById);
	for (const entry of entries) {
		if (!entry || typeof entry !== "object") continue;
		for (const k of liveKeys(entry.questions, entry.pushes)) out.add(k);
	}
	return out;
}

function pendingKeys(list) {
	const out = new Set();
	if (!Array.isArray(list)) return out;
	for (const item of list) {
		if (item && typeof item === "object" && typeof item.key === "string") out.add(item.key);
	}
	return out;
}

/**
 * Notifications to show for newly appeared pending items.
 * ctx: { prevQuestions, prevPushes, currQuestions, currPushes, alreadyNotified (Set or array of dedupe
 * keys), permission, enabled, hidden, focused, chatTitle, isOpenChat (default true) }
 * Returns [{ dedupeKey, tag, title, body, kind, key, durationMs }]. Bodies are plain truncated text, never HTML.
 */
export function notificationsFor(ctx) {
	const { prevQuestions, prevPushes, currQuestions, currPushes, permission, enabled, hidden, focused, chatTitle, isOpenChat } = ctx ?? {};
	if (!enabled || permission !== "granted") return [];
	if (!hidden && focused && isOpenChat !== false) return []; // visible, focused, and looking at this chat already
	const already = ctx.alreadyNotified instanceof Set ? ctx.alreadyNotified : new Set(Array.isArray(ctx.alreadyNotified) ? ctx.alreadyNotified : []);
	const title = typeof chatTitle === "string" && chatTitle.trim() !== "" ? chatTitle : NOTIFY_DEFAULT_TITLE;
	const out = [];
	const prevQ = pendingKeys(prevQuestions);
	if (Array.isArray(currQuestions)) {
		for (const q of currQuestions) {
			if (!q || typeof q !== "object" || typeof q.key !== "string" || q.key === "") continue;
			const dk = dedupeKey("q", q.key);
			if (prevQ.has(q.key) || already.has(dk)) continue;
			out.push({
				dedupeKey: dk,
				tag: `pdw-q-${q.key}`,
				title,
				body: truncateBody(typeof q.question === "string" && q.question !== "" ? q.question : "The agent is asking a question."),
				kind: "question",
				key: q.key,
				durationMs: durationForKind("question"),
			});
		}
	}
	const prevP = pendingKeys(prevPushes);
	if (Array.isArray(currPushes)) {
		for (const p of currPushes) {
			if (!p || typeof p !== "object" || typeof p.key !== "string" || p.key === "") continue;
			const dk = dedupeKey("p", p.key);
			if (prevP.has(p.key) || already.has(dk)) continue;
			const branch = typeof p.branch === "string" && p.branch !== "" ? p.branch : null;
			const reason = typeof p.reason === "string" && p.reason !== "" ? `: ${p.reason}` : "";
			out.push({
				dedupeKey: dk,
				tag: `pdw-p-${p.key}`,
				title,
				body: truncateBody((branch ? `Approval needed to push ${branch}` : "Approval needed for a git push") + reason),
				kind: "push",
				key: p.key,
				durationMs: durationForKind("push"),
			});
		}
	}
	return out;
}

/**
 * QN3: should the app surface its in-app "Allow notifications" bar? Browsers only show the
 * permission prompt from a user gesture, so the bar's Allow click makes the request at the
 * moment a background chat is actually waiting. Denied cannot be re-prompted via the API
 * (the user must fix site settings), so no bar. Granted-but-pref-off still needs the click
 * to enable the pref. ctx: { permission, enabled }.
 */
export function notifyPromptNeeded(ctx) {
	const { permission, enabled } = ctx ?? {};
	if (permission === "denied") return false;
	if (permission === "granted") return !enabled;
	return permission === "default";
}

/**
 * QN6/QN7: fingerprint of the pending keys in background (non-open) chats, used to dedupe
 * status lines for gates that block alerts silently. Permission "denied" cannot be re-prompted
 * via the API and the Allow bar must stay hidden, so without this the page would say nothing
 * when a background chat is waiting; the same applies when the Notification API is unavailable
 * on this origin (no secure context). Returns "" when nothing is pending in the background
 * (or the map is missing/malformed). Map and plain-object tolerant, like attentionLiveKeys.
 * attention: server attention map; openId: currently open chat id.
 */
export function backgroundPendingSignature(attention, openId) {
	const keys = [];
	const entries = attention instanceof Map ? attention.entries() : attention && typeof attention === "object" ? Object.entries(attention) : [];
	for (const [id, entry] of entries) {
		if (String(id) === String(openId)) continue;
		if (Array.isArray(entry?.questions)) for (const q of entry.questions) if (q && typeof q.key === "string" && q.key !== "") keys.push(`q:${q.key}`);
		if (Array.isArray(entry?.pushes)) for (const p of entry.pushes) if (p && typeof p.key === "string" && p.key !== "") keys.push(`p:${p.key}`);
	}
	keys.sort();
	return keys.join("|");
}

/** QN6 name for the denied-permission status dedupe; same fingerprint as backgroundPendingSignature. */
export function notifyDeniedPendingSignature(attention, openId) {
	return backgroundPendingSignature(attention, openId);
}

/**
 * QN7: fingerprint of background pending keys that notificationsFor will silently skip because
 * their dedupe key is already in alreadyNotified (attempted earlier this session — possibly
 * dropped by the OS with no onerror, QN5 suspect 1) even though they count as newly appeared:
 * not in the previous attention entry, or in the chat that was open at the previous update
 * (the QN2 switch-away reset: prev is [] for that chat). The caller snapshots this BEFORE
 * firing, so keys fired by the current pass never count as suppressed. Returns "" when no
 * background item is newly appeared-and-suppressed (or inputs are missing/malformed).
 * ctx: { attention, prev, wasOpenId, openId, alreadyNotified (Set or array of dedupe keys) }
 */
export function notifySuppressedByDedupeSignature(ctx) {
	const { attention, prev, wasOpenId, openId } = ctx ?? {};
	const already = ctx?.alreadyNotified instanceof Set ? ctx.alreadyNotified : new Set(Array.isArray(ctx?.alreadyNotified) ? ctx.alreadyNotified : []);
	if (!already.size || !attention || typeof attention !== "object") return "";
	const keys = [];
	const entries = attention instanceof Map ? attention.entries() : Object.entries(attention);
	for (const [id, entry] of entries) {
		if (String(id) === String(openId)) continue;
		const prevEntry = String(id) === String(wasOpenId) ? null : prev?.[id] ?? null;
		const prevQ = pendingKeys(prevEntry?.questions);
		const prevP = pendingKeys(prevEntry?.pushes);
		if (Array.isArray(entry?.questions)) for (const q of entry.questions) {
			if (!q || typeof q.key !== "string" || q.key === "" || prevQ.has(q.key)) continue;
			const dk = dedupeKey("q", q.key);
			if (already.has(dk)) keys.push(dk);
		}
		if (Array.isArray(entry?.pushes)) for (const p of entry.pushes) {
			if (!p || typeof p.key !== "string" || p.key === "" || prevP.has(p.key)) continue;
			const dk = dedupeKey("p", p.key);
			if (already.has(dk)) keys.push(dk);
		}
	}
	keys.sort();
	return keys.join("|");
}
