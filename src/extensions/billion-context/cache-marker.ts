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
	const at = (messages as Msg[]).findLastIndex((m) => !!m && Array.isArray(m.content) && m.content.some((b) => (b as Rec)?.cache_control));
	if (at < 1 || !isNote(messages[at])) return undefined;
	let to = at - 1;
	while (to >= 0 && (messages[to] == null || isNote(messages[to]) || (Array.isArray(messages[to].content) && messages[to].content.length === 0))) to--;
	if (to < 0) return undefined;
	const target = messages[to] as Msg;
	if (typeof target.content !== "string" && !Array.isArray(target.content)) return undefined;
	const blocks: Rec[] = typeof target.content === "string" ? [{ type: "text", text: target.content }] : [...(target.content as Rec[])];
	const last = blocks.at(-1);
	if (!last || !MARKABLE.has(String(last.type))) return undefined;
	const marker = (messages[at].content as Rec[]).find((b) => b.cache_control)!.cache_control;
	blocks[blocks.length - 1] = { ...last, cache_control: marker };
	const next = [...messages];
	next[to] = { ...target, content: blocks };
	next[at] = { ...messages[at], content: (messages[at].content as Rec[]).map(({ cache_control: _drop, ...b }) => b) };
	return { ...(payload as Rec), messages: next };
}
