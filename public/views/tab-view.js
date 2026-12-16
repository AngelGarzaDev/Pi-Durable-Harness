// Browser-tab indicator (TAB1). Pure helpers, so tests can load this file without a browser.
// The caller (app.js) owns the side effects (tab title text, favicon link); everything decidable
// from the working/attention maps plus the open chat's view overlay lives here.
//
// Scope is global: every chat's pending questions/push approvals and server working labels count,
// with attention taking precedence over working. The open chat may also be described by its latest
// view (openWorking label and { questions, pushes } entry); those overlays REPLACE the open chat's
// map entries rather than adding to them, so a chat present in both sources is never double-counted.
// Map and plain-object maps are both accepted, and odd shapes never throw: they count as nothing.

const FALLBACK_TITLE = "Pi Durable";

function mapEntries(map) {
	if (!map || typeof map !== "object" || Array.isArray(map)) return [];
	let raw;
	try {
		raw = map instanceof Map ? [...map.entries()] : Object.entries(map);
	} catch {
		return [];
	}
	const out = [];
	const seen = new Set();
	for (const [id, value] of raw) {
		const key = String(id);
		if (seen.has(key)) continue;
		seen.add(key);
		out.push([id, value]);
	}
	return out;
}

function isWorkingLabel(value) {
	return typeof value === "string" && value.trim() !== "";
}

function entryCounts(entry) {
	if (entry === true) return { questions: 0, pushes: 0, generic: 1 };
	if (!entry || typeof entry !== "object") return { questions: 0, pushes: 0, generic: 0 };
	return {
		questions: Array.isArray(entry.questions) ? entry.questions.length : 0,
		pushes: Array.isArray(entry.pushes) ? entry.pushes.length : 0,
		generic: 0,
	};
}

/**
 * Aggregate tab state from the server maps, with optional overlays for the open chat.
 * ctx: { workingById, attentionById, openId (default null), openWorking, openEntry }
 * - workingCount: chats whose effective label is a non-blank string.
 * - attentionCount: questions + pushes + generic (`true`) entries across chats.
 * - openWorking: undefined uses the working map; a string/null (any other provided value counts as
 *   that verdict too) replaces the map verdict for openId. Ignored when openId is null.
 * - openEntry: undefined/null uses the attention map; any other value replaces the map entry for
 *   openId (an empty entry therefore clears that chat's pending count). Ignored when openId is null.
 * Returns { kind, attentionCount, workingCount, questionCount, pushCount, attentionKind } where
 * kind is "attention" > "working" > "idle" and attentionKind is "question" | "push" | "mixed" |
 * "generic" | null ("mixed" when more than one of questions/pushes/generic is present).
 */
/** @typedef {{ workingById?: unknown, attentionById?: unknown, openId?: unknown, openWorking?: unknown, openEntry?: unknown }} TabActivityInput */

/**
 * @param {TabActivityInput} [input]
 */
export function tabActivityState(input = {}) {
	const opts = input && typeof input === "object" ? input : {};
	const workingById = opts.workingById;
	const attentionById = opts.attentionById;
	const openId = opts.openId ?? null;
	const openWorking = opts.openWorking;
	const openEntry = opts.openEntry;
	const hasOpen = openId !== null && openId !== undefined;
	const hasOpenEntry = openEntry !== undefined && openEntry !== null;

	let workingCount = 0;
	let seenOpenWorking = false;
	for (const [id, label] of mapEntries(workingById)) {
		const isOpen = hasOpen && String(id) === String(openId);
		if (isOpen) seenOpenWorking = true;
		const effective = isOpen && openWorking !== undefined ? openWorking : label;
		if (isWorkingLabel(effective)) workingCount++;
	}
	if (hasOpen && !seenOpenWorking && openWorking !== undefined && isWorkingLabel(openWorking)) workingCount++;

	let questionCount = 0;
	let pushCount = 0;
	let genericCount = 0;
	let seenOpenAttention = false;
	for (const [id, entry] of mapEntries(attentionById)) {
		const isOpen = hasOpen && String(id) === String(openId);
		if (isOpen) seenOpenAttention = true;
		const effective = isOpen && hasOpenEntry ? openEntry : entry;
		const counts = entryCounts(effective);
		questionCount += counts.questions;
		pushCount += counts.pushes;
		genericCount += counts.generic;
	}
	if (hasOpen && !seenOpenAttention && hasOpenEntry) {
		const counts = entryCounts(openEntry);
		questionCount += counts.questions;
		pushCount += counts.pushes;
		genericCount += counts.generic;
	}

	const attentionCount = questionCount + pushCount + genericCount;
	let attentionKind = null;
	const present = [questionCount > 0, pushCount > 0, genericCount > 0].filter(Boolean).length;
	if (present > 1) attentionKind = "mixed";
	else if (questionCount > 0) attentionKind = "question";
	else if (pushCount > 0) attentionKind = "push";
	else if (genericCount > 0) attentionKind = "generic";

	const kind = attentionCount > 0 ? "attention" : workingCount > 0 ? "working" : "idle";
	return { kind, attentionCount, workingCount, questionCount, pushCount, attentionKind };
}

function positiveCount(value) {
	const num = Number(value);
	return Number.isFinite(num) && num >= 1 ? Math.floor(num) : null;
}

/** Tab title for a tabActivityState result: idle is just the base, working/attention get a prefix. */
export function tabTitle(state, baseTitle) {
	const base = typeof baseTitle === "string" && baseTitle.trim() ? baseTitle.trim() : FALLBACK_TITLE;
	if (!state || typeof state !== "object") return base;
	if (state.kind === "working") return `Working (${positiveCount(state.workingCount) ?? 1}) · ${base}`;
	if (state.kind === "attention") {
		const fromParts = (Number(state.questionCount) || 0) + (Number(state.pushCount) || 0);
		const n = positiveCount(state.attentionCount) ?? positiveCount(fromParts) ?? 1;
		if (state.attentionKind === "question") return `(? ${n}) ${n === 1 ? "Question" : "Questions"} waiting · ${base}`;
		if (state.attentionKind === "push") return `(! ${n}) ${n === 1 ? "Approval" : "Approvals"} waiting · ${base}`;
		return `(! ${n}) Waiting · ${base}`;
	}
	return base;
}

const ICON_SHELL = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3.5" fill="#161a21"/>`;
const ICON_CLOSE = `</svg>`;
function bubblePath(stroke) {
	return `<path d="M3 2.5h10v8H7l-3 3v-3H3z" fill="none" stroke="${stroke}" stroke-width="1.6" stroke-linejoin="round"/>`;
}

// Static favicon glyphs, distinguishable at 16px: an empty bubble (idle), typing dots (working),
// and an exclamation mark (attention). No animation and no text rendering in the SVG.
export const TAB_ICONS = {
	idle: ICON_SHELL + bubblePath("#e7e9ee") + ICON_CLOSE,
	working: ICON_SHELL + bubblePath("#e7e9ee") + `<circle cx="5.5" cy="6.5" r="1.15" fill="#7aa2f7"/><circle cx="8" cy="6.5" r="1.15" fill="#7aa2f7"/><circle cx="10.5" cy="6.5" r="1.15" fill="#7aa2f7"/>` + ICON_CLOSE,
	attention: ICON_SHELL + bubblePath("#e7b04b") + `<rect x="7.55" y="4.7" width="0.95" height="3.6" fill="#e7b04b"/><circle cx="8" cy="9.6" r="0.75" fill="#e7b04b"/>` + ICON_CLOSE,
};

/** data-URI href for a tab kind ("idle" | "working" | "attention"); anything else falls back to idle. */
export function iconHref(kind) {
	const svg = Object.prototype.hasOwnProperty.call(TAB_ICONS, kind) ? TAB_ICONS[kind] : TAB_ICONS.idle;
	return "data:image/svg+xml," + encodeURIComponent(svg);
}
