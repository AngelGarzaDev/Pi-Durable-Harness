// NOTE-MARKER (docs/agents/cards/CACHE.md): pi-ai stamps the Claude cache_control marker on
// the last block of the last user/system message. Whenever a request-only
// [billion-context] or [delegate-budget] note sits there, the marker lands on a note that is
// absent next request, so Claude never reads the cache. This helper moves the marker to the
// last real block before the note(s). Payloads without any cache_control (non-Claude APIs)
// are left untouched (undefined).
type Rec = Record<string, unknown>;
type Msg = { role: string; content: unknown };
const NOTE = /^\[(?:billion-context|delegate-budget)\] /;
const MARKABLE = new Set(["text", "image", "tool_result", "tool_addition", "tool_removal"]);
function firstText(m: Msg): string {
	const b = Array.isArray(m.content) ? (m.content[0] as Rec | undefined)?.text : m.content;
	return typeof b === "string" ? b : "";
}
const isNote = (m: Msg) => !!m && m.role === "user" && NOTE.test(firstText(m));

/** Moves the Claude cache marker from a request-only note to the last block before it. Undefined = leave the body alone. */
export function moveCacheMarkerOffNotes(payload: unknown): unknown | undefined {
	const messages = (payload as { messages?: unknown } | null)?.messages;
	if (!Array.isArray(messages)) return undefined;
	const msgs = messages as Msg[];
	// Manual reverse scan instead of findLastIndex: tsconfig targets ES2022, whose lib has no findLastIndex.
	let at = -1;
	for (let i = msgs.length - 1; i >= 0; i--) {
		const m = msgs[i] as Msg | null;
		if (!m) continue;
		const content: unknown = m.content;
		if (Array.isArray(content) && content.some((b) => (b as Rec)?.cache_control)) { at = i; break; }
	}
	if (at < 1 || !isNote(msgs[at])) return undefined;
	let to = at - 1;
	while (to >= 0) {
		const m = msgs[to] as Msg | null;
		if (m == null || isNote(m)) { to--; continue; }
		const content: unknown = m.content;
		if (Array.isArray(content) && content.length === 0) { to--; continue; }
		break;
	}
	if (to < 0) return undefined;
	const target = msgs[to] as Msg;
	const targetContent: unknown = target.content;
	if (typeof targetContent !== "string" && !Array.isArray(targetContent)) return undefined;
	const blocks: Rec[] = typeof targetContent === "string" ? [{ type: "text", text: targetContent }] : [...(targetContent as Rec[])];
	const last = blocks[blocks.length - 1] as Rec | undefined;
	if (!last || !MARKABLE.has(String(last.type))) return undefined;
	const noteBlocks = msgs[at].content as Rec[];
	const marked = noteBlocks.find((b) => b.cache_control);
	if (!marked) return undefined;
	blocks[blocks.length - 1] = { ...last, cache_control: marked.cache_control };
	const stripped = noteBlocks.map((b) => Object.fromEntries(Object.entries(b).filter(([key]) => key !== "cache_control")));
	const next = [...msgs];
	next[to] = { ...target, content: blocks };
	next[at] = { ...msgs[at], content: stripped };
	return { ...(payload as Rec), messages: next };
}
