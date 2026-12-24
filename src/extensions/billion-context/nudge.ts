// Automatic folding pressure (BC7). Compaction is off when folding is on, so nothing else shrinks a long chat.
// Each request, the view is measured; when it is near the chat's context limit, a note is added to THAT request
// only (never stored), asking the model to compress. The note sits at the end; the beforeProviderRequest hook moves the Claude cache marker off the note onto the preceding block (cache-marker.ts), so the prompt prefix stays cache-safe and the note never takes the marker.
// A ref-range note is added ONLY alongside a fold reminder or a nudge (when the model is already being asked to
// compress/decompress). Sending it on every request made it the model's latest "user" turn, so it answered the
// bookkeeping itself ("Noted — only m00001–…, and I'm not using compress/decompress") on each turn. The valid
// range is otherwise discoverable on demand via the acp_status tool and in compress/decompress results/errors.
// PORT: the kernel's nudge-text.ts has gentle and emergency voices with richer prompts; this is a short version.
// The size estimate is pi-ai's estimateContextTokens (see estimateTokens below) — the same estimator the chat-stats
// footer percentage uses — so the 80%/90% nudge levels fire at the percentage the user actually sees.
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
import type { Cursor, EntryRecord, HookApi } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { assignEntryRefs, validRefRange } from "./refs.js";
import { FOLD_KIND } from "./folds.js";
import { activeFolds as transcriptActiveFolds, statusOf, approxEntryTokens, approxTokensOf, EMERGENCY_AT, GENTLE_AT, ENFORCE_AT, ENFORCE_TARGET_AT, ENFORCE_GRACE_ATTEMPTS, ENFORCE_FREED_MIN, COMPRESS_TOOL_NAME, DECOMPRESS_TOOL_NAME, ACP_STATUS_TOOL_NAME, ACP_RULE_TOOL_NAME, type ProtectionResolver } from "./tools.js";
import { SEARCH_TOOL_NAME, RETRIEVE_TOOL_NAME } from "./search.js";

export { EMERGENCY_AT, GENTLE_AT, ENFORCE_AT, ENFORCE_TARGET_AT, ENFORCE_GRACE_ATTEMPTS, ENFORCE_FREED_MIN }; // owned by tools.ts (acp_status reports them); re-exported for existing importers
import { formatRulesForPrompt, rulesState } from "./rules.js";
import { moveCacheMarkerOffNotes } from "./cache-marker.js";

/** Every committed entry of the conversation, oldest first, read through the hook API (paged).
 *  The hook API defaults to newest-first; ascending is required so ref assignment and rule
 *  replay (adds before their removes) follow transcript order. */
export async function allEntriesVia(api: HookApi, context: Context): Promise<EntryRecord[]> {
	const out: EntryRecord[] = [];
	let cursor: Cursor | undefined;
	for (let i = 0; i < 10_000; i++) {
		const page = await api.entries({ order: "ascending" }, 500, cursor, context);
		out.push(...page.items);
		if (!page.next || page.items.length === 0) break;
		cursor = page.next;
	}
	return out;
}

/** The ref note, so the model knows which refs compress and decompress accept. */
export function refNoteText(validRange: string): string {
	return `Valid refs in this chat: ${validRange}. Use only these refs with compress, decompress and acp_retrieve (a compress end ref past the newest snaps to it).`;
}


/**
 * Token count of a request's messages, measured the same way the chat-stats footer percentage is:
 * anchored on the newest assistant message's provider-reported usage (input + cache + output, which
 * includes the system prompt and tool definitions), with pi-ai's content estimate (chars/3.5 per block)
 * for the messages after that anchor. Measured on live chats 2026-12-11 this matched the provider's
 * actual input tokens (1.00x in 11 of 12 sampled first-compress requests); the previous JSON-length/4
 * estimate ranged 0.69x-1.57x of actual, so nudges appeared to fire "early" against the footer %. The
 * JSON/4 count remains only as a fallback if the estimator itself throws — bookkeeping must never break
 * a request. With no usable usage anchor yet (e.g. the first request of a chat) pi-ai falls back to
 * summing the message contents, which omits the system prompt/tool definitions until the first response.
 */
/** Token estimate plus whether it is anchored on a real provider usage sample (P1a phantom-
 *  pressure hold: with no anchor the estimate omits system/tools and understates the true size,
 *  so emergency wording must not fire on it alone). */
export function anchoredEstimate(messages: readonly Message[]): { tokens: number; anchored: boolean } {
	try {
		const est = estimateContextTokens(messages);
		return { tokens: est.tokens, anchored: est.lastUsageIndex !== null };
	} catch {
		return { tokens: approxTokensOf(messages), anchored: false };
	}
}

export function estimateTokens(messages: readonly Message[]): number {
	return anchoredEstimate(messages).tokens;
}

export function nudgeText(
	estimate: number,
	limit: number,
	opts: { anchored?: boolean; sinceFoldTokens?: number; growthFloorTokens?: number; lastFoldAdequate?: boolean; suggestion?: string } = {},
): string | undefined {
	const ratio = estimate / limit;
	const suggestion = opts.suggestion ? ` Suggested next fold: ${opts.suggestion}.` : "";
	if (ratio >= EMERGENCY_AT) {
		// P1a phantom-pressure hold: an unanchored estimate understates reality (no system/tools
		// counted yet), so it must not trigger the emergency voice — urgent but honest wording.
		if (opts.anchored === false)
			return `The context looks nearly full (estimated ${estimate} of ${limit} tokens, but there is no provider usage sample yet, so treat the size as approximate). Compress older ranges now with the compress tool, before answering.${suggestion}`;
		// P0b percent-free emergency voice (upstream #8153): counts invite parroting; the command stands alone.
		return `The context is nearly full. Compress older ranges now with the compress tool, before answering.${suggestion}`;
	}
	if (ratio >= GENTLE_AT) {
		// P1a cadence: a fold just landed — do not nag again until more conversation accrues.
		// (The emergency voice above is never suppressed by cadence.)
		if (opts.sinceFoldTokens !== undefined && opts.sinceFoldTokens < (opts.growthFloorTokens ?? 2000) && opts.lastFoldAdequate !== false) return undefined;
		return `The context is filling up (about ${estimate} of ${limit} tokens). Consider compressing older, finished ranges with the compress tool.${suggestion}`;
	}
	return undefined;
}

/** Active folds visible in this request, found by their restore hint (the fold message text, see folds.ts). */
export function activeFolds(messages: readonly Message[]): { first: string; last: string }[] {
	const out: { first: string; last: string }[] = [];
	for (const m of messages) {
		if (m.role !== "user") continue;
		for (const b of m.content as any[]) {
			if (b?.type !== "text") continue;
			const hit = /\[billion-context\] Folded (m\d+)–(m\d+) /.exec(b.text ?? "");
			if (hit) out.push({ first: hit[1]!, last: hit[2]! });
		}
	}
	return out;
}

/** Newest folded ranges listed in the per-request note (upstream BLOCK_MAP_MAX_SHOWN=8; older
 *  ranges stay discoverable via their in-context summary markers and search_context). */
export const FOLD_LIST_MAX_SHOWN = 8;

/** The folded-range list text for the per-request note, capped at the newest ranges. */
export function formatFoldList(folds: readonly { first: string; last: string }[]): string {
	const shown = folds.length > FOLD_LIST_MAX_SHOWN ? folds.slice(-FOLD_LIST_MAX_SHOWN) : folds;
	const older = folds.length - shown.length;
	const list = shown.map((f) => `${f.first}–${f.last}`).join(", ");
	return older > 0 ? `…+${older} older · ${list}` : list;
}

/** P0c/P1e request-shaping helpers (view-only; the transcript is never rewritten). */
export const CCR_ELIDE_CHARS = 12000;
export const EMERGENCY_TRUNCATE_MIN_CHARS = 4000;

function stableStringify(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
	if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
	const rec = value as Record<string, unknown>;
	return `{${Object.keys(rec).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(",")}}`;
}

function stripRefTag(text: string): string {
	return text.replace(/^\s*<acp ref="m\d+"\/>\s*\n?/, "");
}

/** Match key ignoring a leading ref tag, so already-tagged copies still match their entry. */
function matchKey(m: Message): string {
	const clone: any = { ...m };
	if (typeof clone.content === "string") clone.content = stripRefTag(clone.content);
	else if (Array.isArray(clone.content)) {
		let stripped = false;
		clone.content = clone.content.map((b: any) => {
			if (!stripped && b?.type === "text" && typeof b.text === "string") {
				stripped = true;
				return { ...b, text: stripRefTag(b.text) };
			}
			return b;
		});
	}
	return stableStringify(clone);
}

type MatchedEntry = { ref: string; entry: EntryRecord };

/** Align request messages to transcript entries by exact (tag-insensitive) content, queue order for duplicates. */
function matchEntries(messages: readonly Message[], entries: readonly EntryRecord[]): (MatchedEntry | undefined)[] {
	const refs = assignEntryRefs(entries);
	// Folded originals produce no request message (the summary replaces them), so they are not
	// match candidates: an identical visible duplicate must tag as itself, not its folded twin.
	const foldedRefs = new Set(transcriptActiveFolds(entries).flatMap((f) => f.data.refs ?? []));
	const queues = new Map<string, MatchedEntry[]>();
	for (const entry of refs.ordered) {
		const ref = refs.refOf.get(entry.id)!;
		if (foldedRefs.has(ref)) continue;
		for (const m of entry.model ?? []) {
			const key = matchKey(m as Message);
			const q = queues.get(key) ?? [];
			q.push({ ref, entry });
			queues.set(key, q);
		}
	}
	return messages.map((m) => queues.get(matchKey(m))?.shift());
}

export function messageText(m: Message): string {
	const c = (m as { content?: unknown }).content;
	if (typeof c === "string") return c;
	if (!Array.isArray(c)) return "";
	const out: string[] = [];
	for (const b of c as any[]) {
		if (b?.type === "text" && typeof b.text === "string") out.push(b.text);
		else if (b?.type === "toolCall") out.push(JSON.stringify(b.arguments ?? {}));
	}
	return out.join("\n");
}

/** P0c: prefix matched user/assistant text messages with their stable `<acp ref="…"/>` tag.
 *  Tool results and tool-call-only assistant messages stay untouched (provider-sensitive). */
export function tagMessageRefs(messages: readonly Message[], entries: readonly EntryRecord[]): Message[] {
	const hits = matchEntries(messages, entries);
	return messages.map((m, i) => {
		const hit = hits[i];
		if (!hit || (m.role !== "user" && m.role !== "assistant")) return m;
		const tag = `<acp ref="${hit.ref}"/>`;
		if (typeof m.content === "string") return m.content.startsWith(tag) ? m : { ...m, content: `${tag}\n${m.content}` };
		if (!Array.isArray(m.content)) return m;
		const blocks = [...(m.content as any[])];
		const at = blocks.findIndex((b) => b?.type === "text" && typeof b.text === "string");
		if (at >= 0) {
			if (blocks[at].text.startsWith(tag)) return m;
			blocks[at] = { ...blocks[at], text: `${tag}\n${blocks[at].text}` };
			return { ...m, content: blocks };
		}
		if (m.role === "user") return { ...m, content: [{ type: "text", text: tag }, ...blocks] };
		return m;
	}) as Message[];
}

/** P1e CCR: replace matched oversized tool results with a retrieve placeholder (view-only). */
export function elideLargeToolResults(messages: readonly Message[], entries: readonly EntryRecord[], threshold = CCR_ELIDE_CHARS): Message[] {
	const hits = matchEntries(messages, entries);
	return messages.map((m, i) => {
		const hit = hits[i];
		if (!hit || m.role !== "toolResult") return m;
		const toolName = (m as any).toolName ?? (hit.entry.model?.[0] as any)?.toolName;
		if (toolName === "acp_retrieve") return m;
		const len = messageText(m).length;
		if (len <= threshold) return m;
		const placeholder = `[billion-context] Large tool result elided in this request (${hit.ref}, ${toolName ?? "tool"}, ${len} chars). Call acp_retrieve(ref: "${hit.ref}") to read it; the transcript keeps the original.`;
		return { ...m, content: typeof m.content === "string" ? placeholder : [{ type: "text", text: placeholder }] } as Message;
	});
}

/** Raw tool-call text guard (2026-12-20, docs/bugs/raw-tool-call-text-devolution.md): a model
 *  sometimes emits a tool call as plain assistant text (atem/antml XML, or codemode `tools.*`
 *  JavaScript written as prose). Nothing executes it — providers classify by block type, and
 *  pi-ai has no text-mode tool parser — but the stored text block is replayed verbatim on every
 *  later request, so the model pattern-completes from its own leaked fragments and the run
 *  devolves into repeated, garbled raw syntax. This guard breaks that loop in the request view
 *  only (transcript untouched): an assistant text block that reads as a raw tool call outside
 *  any code fence/inline-code quoting is replaced with a placeholder saying it did not execute
 *  and must be re-issued as a real tool call. Deliberately conservative: paired code fences
 *  and inline-code mentions are legitimate prose quoting code and do not fire (an *unclosed*
 *  fence does not mask later text — garbled leaks carry stray backticks); user and toolResult
 *  messages are never touched; structured toolCall blocks are untouched. A false positive on
 *  unfenced discussion is recoverable: the placeholder names the entry ref to read the original
 *  back. No logging: the same block would be re-scrubbed (and re-logged) on every later request. */
function outsideQuotedCode(text: string): string {
	return text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
}

export function looksLikeRawToolCallText(text: string): boolean {
	const t = outsideQuotedCode(text);
	return (
		/<(?:atem|antml):(?:function_calls|invoke|parameter)\b/.test(t) ||
		/<function_calls>\s*<invoke\b/.test(t) ||
		/<invoke\s+name\s*=/.test(t) ||
		/\bawait\s+tools\.[A-Za-z_$][\w$]*\s*\(/.test(t) ||
		/(?:^|\n)[ \t]*tools\.[A-Za-z_$][\w$]*\s*\(/.test(t)
	);
}

export function scrubRawToolCallText(messages: readonly Message[], entries: readonly EntryRecord[]): Message[] {
	const hits = matchEntries(messages, entries);
	return messages.map((m, i) => {
		if (m.role !== "assistant") return m;
		const hitRef = hits[i]?.ref;
		const ref = hitRef ?? "unknown ref";
		const placeholder = (len: number) =>
			`[billion-context] Raw tool-call text elided in this request (${ref}, ${len} chars): earlier output was shown as plain text instead of a real tool call and did not execute. If that action is still needed, re-issue it as a proper tool call; do not repeat the raw syntax.${hitRef ? ` Call acp_retrieve(ref: "${hitRef}") to read the original text if it was legitimate discussion or quoting.` : ""} The transcript keeps the original.`;
		const content: unknown = (m as { content?: unknown }).content;
		if (typeof content === "string") return looksLikeRawToolCallText(content) ? ({ ...m, content: placeholder(content.length) } as unknown as Message) : m;
		if (!Array.isArray(m.content)) return m;
		let changed = false;
		const blocks = (m.content as any[]).map((b) => {
			if (b?.type === "text" && typeof b.text === "string" && looksLikeRawToolCallText(b.text)) {
				changed = true;
				const copy = { ...b, text: placeholder(b.text.length) } as Record<string, unknown>;
				delete copy.textSignature; // content changed materially; a provider text signature must not replay with new text
				return copy;
			}
			return b;
		});
		return changed ? ({ ...m, content: blocks } as Message) : m;
	});
}

/** Loop scrubber (LOOP-SCRUB, 2026-12-24 incident): an assistant entry can degenerate into a long run of
 *  repeated bare acp ref lines — or, in a giant block, repeated identical lines — and feeding that back grows
 *  both the degeneration and the context bill. View-only (transcript untouched, original retrievable via
 *  acp_retrieve): runs collapse to the first line plus a marker. Assistant messages only, mirroring
 *  scrubRawToolCallText; user/toolResult/structured toolCall blocks are untouched. */
const LOOP_MIN_REF_RUN = 8;
const LOOP_GIANT_CHARS = 12000;
const LOOP_MIN_REPEAT_RUN = 30;

function digitKey(line: string): string {
	return line.replace(/\d+/g, "#");
}

export function scrubLoopInText(text: string, refLabel?: string): string {
	const where = refLabel ? " (" + refLabel + ")" : "";
	const lines = text.split("\n");
	const fenced: boolean[] = [];
	let inFence = false;
	for (const l of lines) {
		const fence = /^\s*```/.test(l);
		fenced.push(inFence || fence);
		if (fence) inFence = !inFence;
	}
	const keys = text.length > LOOP_GIANT_CHARS ? lines.map(digitKey) : [];
	const out: string[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i] as string;
		if (!fenced[i] && /^\s*<acp ref="m\d+"\/>\s*$/.test(line)) {
			let j = i + 1;
			while (j < lines.length && !fenced[j] && /^\s*<acp ref="m\d+"\/>\s*$/.test(lines[j] as string)) j++;
			const run = j - i;
			out.push(line);
			if (run >= LOOP_MIN_REF_RUN) out.push("[billion-context] Loop scrubber: collapsed " + (run - 1) + " repeated bare acp ref lines in this request view" + where + "; the transcript entry keeps the original text (acp_retrieve it if needed).");
			else for (let k = i + 1; k < j; k++) out.push(lines[k] as string);
			i = j;
			continue;
		}
		if (text.length > LOOP_GIANT_CHARS && !fenced[i] && line.trim() !== "") {
			const key = keys[i] as string;
			let j = i + 1;
			while (j < lines.length && !fenced[j] && (lines[j] as string).trim() !== "" && keys[j] === key) j++;
			const run = j - i;
			if (run >= LOOP_MIN_REPEAT_RUN) {
				out.push(line);
				out.push("[billion-context] Loop scrubber: collapsed " + (run - 1) + " repeated identical lines in this request view" + where + "; the transcript entry keeps the original text.");
				i = j;
				continue;
			}
		}
		out.push(line);
		i++;
	}
	const joined = out.join("\n");
	return joined === text ? text : joined;
}

export function scrubLoopText(messages: readonly Message[], entries: readonly EntryRecord[]): Message[] {
	const hits = matchEntries(messages, entries);
	return messages.map((m, i) => {
		if (m.role !== "assistant") return m;
		const refLabel = hits[i]?.ref;
		const content: unknown = (m as { content?: unknown }).content;
		if (typeof content === "string") {
			const next = scrubLoopInText(content, refLabel);
			return next === content ? m : ({ ...m, content: next } as unknown as Message);
		}
		if (!Array.isArray(m.content)) return m;
		let changed = false;
		const blocks = (m.content as any[]).map((b) => {
			if (b?.type === "text" && typeof b.text === "string") {
				const next = scrubLoopInText(b.text, refLabel);
				if (next !== b.text) {
					changed = true;
					const copy = { ...b, text: next } as Record<string, unknown>;
					delete copy.textSignature;
					return copy;
				}
			}
			return b;
		});
		return changed ? ({ ...m, content: blocks } as Message) : m;
	});
}

// True when a message carries tool-call blocks: eliding it would delete the calls and orphan
// their tool results (every OpenAI-wire provider rejects a result whose call is gone — see
// turn-integrity.ts), so such messages are never valve candidates.
function hasToolCall(m: Message): boolean {
	const c = (m as { content?: unknown }).content;
	return Array.isArray(c) && c.some((b) => (b as { type?: unknown })?.type === "toolCall");
}

/** Emergency truncate valve: at/over the limit only, elide the bulkiest older matched messages
 *  (view-only, newest 8 untouched) so the provider call can still go through. Tool-call-carrying
 *  messages are exempt: replacing them would orphan the paired tool results. */
export function emergencyTruncate(messages: readonly Message[], entries: readonly EntryRecord[], limit: number): Message[] {
	if (!(limit > 0) || anchoredEstimate(messages).tokens < limit) return [...messages];
	const hits = matchEntries(messages, entries);
	const recentStart = Math.max(0, messages.length - 8);
	const candidates = messages
		.map((m, i) => ({ m, i, hit: hits[i], len: messageText(m).length, toolName: (m as any).toolName ?? (hits[i]?.entry.model?.[0] as any)?.toolName }))
		.filter((c) => c.hit && c.i < recentStart && c.len > EMERGENCY_TRUNCATE_MIN_CHARS && c.toolName !== "acp_retrieve" && !hasToolCall(c.m))
		.sort((a, b) => b.len - a.len);
	if (candidates.length === 0) return [...messages];
	const out = [...messages];
	for (const c of candidates) {
		// Stop as soon as the pressure is relieved — eliding every candidate overshoots.
		if (anchoredEstimate(out).tokens < limit) break;
		const placeholder = `[billion-context] Emergency truncation in this request (${c.hit!.ref}, ${c.len} chars elided to relieve context pressure). Use search_context, decompress, or acp_retrieve(ref: "${c.hit!.ref}") to recover; the transcript keeps the original.`;
		out[c.i] = { ...c.m, content: typeof c.m.content === "string" ? placeholder : [{ type: "text", text: placeholder }] } as Message;
	}
	return out;
}

/** Final pairing guard for the request view (OR2, 2026-12-18): drop tool results that have no
 *  matching tool call earlier in the SAME request, so no provider sees an orphan
 *  `function_call_output` (Meta/OpenAI-wire 400: "No function call found for function call output
 *  with call_id ..." — deterministic on every retry, and the model cannot compress its way out
 *  because its request never goes through). Core context derivation already drops unmatched
 *  results, but hook output is NOT re-ordered afterwards, the transforms above run after that
 *  derivation, stored call/result id forms can diverge (Responses `call|item` on the call side,
 *  bare `call` on the result side), and pi-ai's conversion skips error/aborted assistants while
 *  passing every result through. So, in request order:
 *  - a result pairs only with a toolCall block from an earlier assistant that is not
 *    error/aborted (the assistants pi-ai skips cannot anchor a result) and with no user
 *    message intervening (pi-ai synthesizes a result at a user boundary, so a late real
 *    result would duplicate it on the wire);
 *  - exact-id matches pass as-is; a prefix-only match (bare `call_X` vs stored `call_X|fc_Y`,
 *    either direction) is rewritten to the call's exact id so wire normalization maps both sides
 *    to the same call_id. Prefix matching queues per call occurrence and, when the result names
 *    a tool, requires the same tool name — parallel calls can share a call_id prefix while
 *    differing by item id, and a bare result must not steal a sibling's slot;
 *  - results with no such call, results arriving before their call, and duplicate results for a
 *    call already answered in this request are dropped (view-only; the transcript is untouched).
 *  Runs last in the hook, after elision and the emergency valve. */
export function dropUnpairedToolResults(messages: readonly Message[]): Message[] {
	type CallOcc = { id: string; name: string | undefined; gen: number; answered: boolean };
	const byExactId = new Map<string, CallOcc[]>();
	const byPrefix = new Map<string, CallOcc[]>();
	let gen = 0;
	const out: Message[] = [];
	for (const m of messages) {
		const role = (m as { role?: unknown }).role;
		if (role === "assistant") {
			const stopReason = (m as { stopReason?: unknown }).stopReason;
			if (stopReason !== "error" && stopReason !== "aborted") {
				const content = (m as { content?: unknown }).content;
				if (Array.isArray(content)) {
					for (const b of content as { type?: unknown; id?: unknown; name?: unknown }[]) {
						if (b?.type === "toolCall" && typeof b.id === "string" && b.id) {
							const occ: CallOcc = { id: b.id, name: typeof b.name === "string" ? b.name : undefined, gen, answered: false };
							const exactQueue = byExactId.get(b.id) ?? [];
							exactQueue.push(occ);
							byExactId.set(b.id, exactQueue);
							const prefix = b.id.split("|")[0]!;
							const prefixQueue = byPrefix.get(prefix) ?? [];
							prefixQueue.push(occ);
							byPrefix.set(prefix, prefixQueue);
						}
					}
				}
			}
			out.push(m);
			continue;
		}
		if (role === "user") gen++;
		if (role === "toolResult") {
			const rawId = (m as { toolCallId?: unknown }).toolCallId;
			const id = typeof rawId === "string" ? rawId : "";
			const toolName = (m as { toolName?: unknown }).toolName;
			const name = typeof toolName === "string" ? toolName : undefined;
			let occ: CallOcc | undefined;
			if (id) {
				occ = (byExactId.get(id) ?? []).find((o) => !o.answered && o.gen === gen)
					?? (byPrefix.get(id.split("|")[0]!) ?? []).find((o) => !o.answered && o.gen === gen && (name === undefined || o.name === undefined || o.name === name));
			}
			if (!occ) continue;
			occ.answered = true;
			out.push(id === occ.id ? m : ({ ...m, toolCallId: occ.id } as Message));
			continue;
		}
		out.push(m);
	}
	return out;
}

// --- Graduated context enforcement (CONTEXT-ENFORCE) ---
// At ENFORCE_AT of the chat limit (anchored estimate only, like the nudge) the offered tools shrink
// to the fold set. Enforcement clears only at ENFORCE_TARGET_AT (hysteresis; trigger-to-target
// frees >= ENFORCE_FREED_MIN). Fold attempts are counted from FOLD_KIND entries committed after the
// trigger. At ENFORCE_GRACE_ATTEMPTS the harness fallback (upstream compaction) is requested once;
// at twice that the chat is in the stopped state (still restricted, notation says so each request).
// Stall rescue (TOOL-LOSS, docs/bugs/enforcement-strands-chat-without-fold-attempt.md): the fallback
// also fires after 2*GRACE restricted requests regardless of attempts (stopped at 4*), so a chat
// that stops folding (0, 1 or 2 attempts — attempts are monotonic) is not stranded restricted forever.
// Release (TOOL-LOSS Card 2): a stopped chat whose compaction failed repeatedly or came back too
// small releases (unrestricted) instead of locking forever; the registry suppression latch (Card 3)
// keeps it from instantly re-triggering until the ratio falls below ENFORCE_AT.
export type EnforceFallbackDetail = { ratio: number; limit: number; attempts: number; estTokens: number; stopped: boolean };
export type EnforceOptions = { onEnforceFallback?: (conversationId: number, context: Context, detail: EnforceFallbackDetail) => Promise<boolean> | boolean | void; registry?: EnforcementRegistry };
export type EnforceState = { triggerRatio: number; triggerEntryCount: number; fallbackRequested: boolean; stopped: boolean; restrictedRequests?: number; triggerLimit?: number; fallbackAttempts?: number };
export type EnforceEvaluation = { next: EnforceState | undefined; restricted: boolean; triggerFallback: boolean; justTriggered: boolean; cleared: boolean; stoppedNow: boolean; released: boolean };
/** Shared enforcement state (TOOL-LOSS Cards 2-3): the hooks mutate it, the server reads it for
 *  the locked notice and the owner unlock. `suppressed` chats stay unlocked until the ratio falls
 *  below ENFORCE_AT (the hooks drop the latch there), so a release/unlock never instantly re-locks. */
export type EnforcementRegistry = {
	states: Map<number, EnforceState>;
	suppressed: Set<number>;
	stateFor: (conversationId: number) => EnforceState | undefined;
	unlock: (conversationId: number) => boolean;
};
/** Owner/manual unlock: drop the lock and latch suppression so the chat does not re-lock on the next
 *  request. Returns whether the chat was locked. */
export function unlockEnforcement(registry: EnforcementRegistry, conversationId: number): boolean {
	const wasLocked = registry.states.delete(conversationId);
	// Latch suppression only when a lock actually existed: unlocking an unlocked chat must not
	// silently disable enforcement until the next sub-threshold request (reviewer finding 5).
	if (wasLocked) registry.suppressed.add(conversationId);
	return wasLocked;
}
export function makeEnforcementRegistry(): EnforcementRegistry {
	const states = new Map<number, EnforceState>();
	const suppressed = new Set<number>();
	const registry: EnforcementRegistry = {
		states,
		suppressed,
		stateFor: (id) => states.get(id),
		unlock: (id) => unlockEnforcement(registry, id),
	};
	return registry;
}
export const FOLD_TOOLSET: readonly string[] = [COMPRESS_TOOL_NAME, DECOMPRESS_TOOL_NAME, ACP_STATUS_TOOL_NAME, ACP_RULE_TOOL_NAME, SEARCH_TOOL_NAME, RETRIEVE_TOOL_NAME];
const FOLD_TOOLSET_SET = new Set<string>(FOLD_TOOLSET);
export function toolNameOf(tool: unknown): string | undefined {
	if (!tool || typeof tool !== "object") return undefined;
	const t = tool as { name?: unknown; function?: { name?: unknown } };
	if (typeof t.name === "string") return t.name;
	if (t.function && typeof t.function.name === "string") return t.function.name;
	return undefined;
}
/** Keep only fold-set tools, across Anthropic {name} and OpenAI {function:{name}} tool shapes. */
export function filterToolsToFoldSet(tools: unknown[]): unknown[] {
	return tools.filter((t) => { const name = toolNameOf(t); return name !== undefined && FOLD_TOOLSET_SET.has(name); });
}
export type PayloadFilterResult = { payload: any; droppedUnknown: number };
/** Shape-driven restricted-mode payload filtering (reviewer HIGH2): handles Anthropic {name}, OpenAI
 *  {function:{name}}, Google {functionDeclarations:[{name}]} wrappers and Bedrock
 *  {toolConfig:{tools:[{toolSpec:{name}}]}} without branching on the provider api id. Entries with no
 *  extractable name are dropped (fail closed) and counted in droppedUnknown for the bc-enforce log. */
export function filterPayloadTools(payloadIn: any): PayloadFilterResult {
	if (!payloadIn || typeof payloadIn !== "object") return { payload: payloadIn, droppedUnknown: 0 };
	let droppedUnknown = 0;
	let payload = payloadIn;
	const keepNamed = (name: unknown): boolean => {
		if (typeof name !== "string") { droppedUnknown++; return false; }
		return FOLD_TOOLSET_SET.has(name);
	};
	if (Array.isArray(payload.tools)) {
		let changed = false;
		const mapped = payload.tools.map((t: any) => {
			if (t && typeof t === "object" && Array.isArray(t.functionDeclarations)) {
				const kept = t.functionDeclarations.filter((d: any) => keepNamed(toolNameOf(d)));
				if (kept.length !== t.functionDeclarations.length) changed = true;
				return kept === t.functionDeclarations ? t : { ...t, functionDeclarations: kept };
			}
			return t;
		});
		const tools = mapped.filter((t: any) => {
			if (t && typeof t === "object" && Array.isArray(t.functionDeclarations)) return t.functionDeclarations.length > 0;
			const keep = keepNamed(toolNameOf(t));
			if (!keep) changed = true;
			return keep;
		});
		if (changed) payload = { ...payload, tools };
	}
	const tc = payload.toolConfig;
	if (tc && Array.isArray(tc.tools)) {
		const kept = tc.tools.filter((t: any) => keepNamed(t?.toolSpec?.name));
		if (kept.length !== tc.tools.length) payload = { ...payload, toolConfig: { ...tc, tools: kept } };
	}
	return { payload, droppedUnknown };
}
export function countFoldAttempts(entries: readonly EntryRecord[], fromIndex: number): number {
	// Outcome-blind (like folds.ts occurrence aging): count compress toolCall blocks since the trigger,
	// successful or not, so repeated failed compress calls still advance grace/fallback/stop. A successful
	// call also commits bc.fold entries, but counting toolCalls only avoids double-counting it.
	const seen = new Set<string>();
	let n = 0;
	for (let i = Math.max(0, fromIndex); i < entries.length; i++) {
		const model = (entries[i] as unknown as { model?: unknown }).model;
		if (!Array.isArray(model)) continue;
		for (const m of model as Array<{ content?: unknown }>) {
			if (!Array.isArray(m?.content)) continue;
			for (const b of m.content as Array<{ type?: unknown; name?: unknown; id?: unknown }>) {
				if (b?.type === "toolCall" && b.name === COMPRESS_TOOL_NAME) {
					const key = typeof b.id === "string" && b.id ? b.id : "i" + i + ":" + n;
					if (!seen.has(key)) { seen.add(key); n++; }
				}
			}
		}
	}
	return n;
}
export function evaluateEnforcement(prev: EnforceState | undefined, input: { ratio: number; anchored: boolean; attempts: number; entryCount: number; disabled: boolean; limit?: number; suppressTrigger?: boolean }): EnforceEvaluation {
	const base = { triggerFallback: false, justTriggered: false, cleared: false, stoppedNow: false, released: false };
	if (input.disabled) return { ...base, next: undefined, restricted: false, cleared: prev !== undefined };
	// Post-fold anchor lag (reviewer): a committed fold's fresh timestamp can leave the first post-fold
	// estimate unanchored; attempts>0 (a compress call since the trigger) lets an at-target ratio clear.
	// prev.fallbackRequested (TOOL-LOSS): harness compaction was already requested, so an at-target
	// ratio clears despite anchor lag / zero attempts instead of re-restricting a compacted chat.
	const limitChanged = prev !== undefined && prev.triggerLimit !== undefined && input.limit !== undefined && input.limit !== prev.triggerLimit;
	if (prev && input.ratio <= ENFORCE_TARGET_AT && (input.anchored || input.attempts > 0 || prev.fallbackRequested || prev.stopped || limitChanged)) return { ...base, next: undefined, restricted: false, cleared: true };
	// Real way out (TOOL-LOSS Card 2): a stopped chat whose fallback compaction already ran (still
	// requested) or failed at least twice, still above target on an anchored estimate, releases
	// unrestricted instead of locking forever. The hooks latch suppression on release.
	if (prev && prev.stopped && input.ratio > ENFORCE_TARGET_AT && input.anchored && (prev.fallbackRequested || (prev.fallbackAttempts ?? 0) >= 2)) return { ...base, next: undefined, restricted: false, released: true };
	if (!prev) {
		if (!input.suppressTrigger && input.anchored && input.ratio >= ENFORCE_AT) return { ...base, next: { triggerRatio: input.ratio, triggerEntryCount: input.entryCount, fallbackRequested: false, stopped: false, restrictedRequests: 1, ...(input.limit !== undefined ? { triggerLimit: input.limit } : {}) }, restricted: true, justTriggered: true };
		return { ...base, next: undefined, restricted: false };
	}
	// restrictedRequests counts restricted evaluations (trigger = 1); undefined tolerated as 0 so
	// legacy/test states without the counter still work (TOOL-LOSS).
	const restrictedRequests = (prev.restrictedRequests ?? 0) + 1;
	let next: EnforceState = { ...prev, restrictedRequests };
	let triggerFallback = false;
	let stoppedNow = false;
	if ((input.attempts >= ENFORCE_GRACE_ATTEMPTS || restrictedRequests >= 2 * ENFORCE_GRACE_ATTEMPTS) && !prev.fallbackRequested) { next = { ...next, fallbackRequested: true, fallbackAttempts: (prev.fallbackAttempts ?? 0) + 1 }; triggerFallback = true; }
	if ((input.attempts >= 2 * ENFORCE_GRACE_ATTEMPTS || restrictedRequests >= 4 * ENFORCE_GRACE_ATTEMPTS) && next.fallbackRequested && input.ratio > ENFORCE_TARGET_AT) { stoppedNow = !prev.stopped; next = { ...next, stopped: true }; }
	return { next, restricted: true, triggerFallback, justTriggered: false, cleared: false, stoppedNow, released: false };
}
export function enforcementNote(input: { estTokens: number; limit: number; attempts: number; stopped: boolean; fallbackRequested?: boolean }): string {
	const target = Math.round(ENFORCE_TARGET_AT * input.limit);
	const toFree = Math.max(0, input.estTokens - target);
	const pct = Math.round(ENFORCE_TARGET_AT * 100);
	if (input.stopped) return "CONTEXT ENFORCEMENT \u2014 WORK STOPPED: only the folding tools are available. The context is at ~" + input.estTokens + " of " + input.limit + " tokens; fold older ranges until it is at or below " + target + " (~" + pct + "%), freeing at least " + toFree + " tokens. Fold attempts used: " + input.attempts + ". Checkpoint writes and other tools are unavailable until enforcement clears.";
	const graceLeft = Math.max(0, ENFORCE_GRACE_ATTEMPTS - input.attempts);
	const stopLeft = Math.max(0, 2 * ENFORCE_GRACE_ATTEMPTS - input.attempts);
	return "CONTEXT ENFORCEMENT: only the folding tools are available until the context is at or below " + target + " (~" + pct + "%) of the " + input.limit + "-token limit (now ~" + input.estTokens + "; free at least " + toFree + " tokens). Fold attempts used: " + input.attempts + " (" + graceLeft + " left before the harness compacts for you; " + stopLeft + " left before work stops). Compress finished ranges with ONE well-planned compress call, preserving instructions verbatim, decisions, ids, paths and open threads. Checkpoint writes and other tools are unavailable until enforcement clears." + (input.fallbackRequested ? " Harness compaction has already been requested once for this chat; if the context still has not fallen, fold finished ranges with compress." : "");
}
export function billionContextHooks(contextLimit: (conversationId: number) => number | undefined, resolveProtection?: ProtectionResolver, options: EnforceOptions = {}) {
	// Nudge-decision diagnostics (docs/bugs/billion-context-nudge-not-delivered.md): last logged
	// band:decision per chat, in this closure (one hooks install per process). Logged only on
	// change (plus once per chat for no-limit), so a long session emits a handful of `bc-nudge`
	// lines instead of one per request — enough to distinguish never-due from due-but-undelivered.
	const lastNudgeLog = new Map<number, string>();
	// CONTEXT-ENFORCE per-chat enforcement state (one hooks install per process, keyed by chat id).
	// In-memory only: a restart re-triggers at >=95% but resets attempt/deadline counters (accepted).
	const registry = options.registry ?? makeEnforcementRegistry();
	const enforceStates = registry.states;
	const suppressedEnforce = registry.suppressed;
	const logNudgeDecision = (chatId: number, band: string, decision: string, estTokens: number | undefined, limit: number | undefined, anchored: boolean | undefined) => {
		const key = `${band}:${decision}:${limit ?? "none"}:${anchored ?? "unknown"}`;
		if (lastNudgeLog.get(chatId) === key) return;
		lastNudgeLog.set(chatId, key);
		console.log(`bc-nudge chat=${chatId} band=${band} decision=${decision} estTokens=${estTokens ?? "none"} limit=${limit ?? "none"} anchored=${anchored ?? "unknown"}`);
	};
	return [
		hook(GenerationTask, {
			// NOTE-MARKER: pi-ai stamps cache_control on the last block of the last user/system
			// message, which is the request-only note whenever one is sent — and the note is absent
			// next request, so Claude would never read the cache. Move the marker to the last block
			// before the note (cache-marker.ts). Bodies without cache_control are returned
			// untouched, so default Muse/OpenAI requests do not change; Anthropic-format
			// cache_control under another API (e.g. OpenRouter Claude completions) gets the same move.
			beforeProviderRequest: (request, api) => {
				const payloadIn: any = request.payload;
				let payload: any = payloadIn;
				const next = moveCacheMarkerOffNotes(payloadIn);
				if (next !== undefined) payload = next;
				const chatId = Number(api.conversationId);
				const chatLimit = contextLimit(chatId);
				if (resolveProtection?.(chatId)?.enforce === false || chatLimit === undefined || !(chatLimit > 0)) { enforceStates.delete(chatId); suppressedEnforce.delete(chatId); }
				const st = enforceStates.get(chatId);
				if (st && payload && typeof payload === "object") {
					const res = filterPayloadTools(payload);
					if (res.payload !== payload) payload = res.payload;
					if (res.droppedUnknown > 0) console.log("bc-enforce chat=" + chatId + " event=filter-unknown-shape dropped=" + res.droppedUnknown + " api=" + String((request as any).model?.api ?? "unknown"));
				}
				return payload === payloadIn ? undefined : { payload };
			},
			beforeRequest: async (request, api, context) => {
				const parts: string[] = [];
				const entries = await allEntriesVia(api, context);
				const refs = assignEntryRefs(entries);
				let prepared = elideLargeToolResults(scrubLoopText(scrubRawToolCallText(tagMessageRefs(request.messages, entries), entries), entries), entries);
				const folds = activeFolds(request.messages);
				// The ref-range note is gated on a fold reminder or a compress nudge only (see below);
				// a rules-only note must never drag in ref bookkeeping.
				let foldOrNudge = false;
				if (folds.length) {
					foldOrNudge = true;
					const list = formatFoldList(folds);
					parts.push(
						`Folded ranges in this context: ${list}. If the user asks for the exact earlier wording, or you need a folded detail, call acp_retrieve for one entry or decompress with ref set to the first ref of that range before answering.`,
					);
				}
				const rules = rulesState(entries).rules;
				if (rules.length) parts.push(formatRulesForPrompt(rules));
				const chatId = Number(api.conversationId);
				const limit = contextLimit(chatId);
				if (limit === undefined || !(limit > 0)) { enforceStates.delete(chatId); suppressedEnforce.delete(chatId); logNudgeDecision(chatId, "no-limit", "disabled", undefined, undefined, undefined); }
				if (limit !== undefined && limit > 0) {
					const estPre = anchoredEstimate(prepared);
					prepared = emergencyTruncate(prepared, entries, limit);
					// BC-P3: band judged pre-valve (post-CCR-elision) so view-only relief cannot mask stored health;
					// the valve below still guarantees the sent view fits the provider limit.
					const est = estPre; // BC-P3: band judged pre-valve so view-only relief cannot mask stored health
					let sinceFoldTokens: number | undefined;
					for (const e of entries) {
						if (e.kind === FOLD_KIND) sinceFoldTokens = 0;
						else if (sinceFoldTokens !== undefined && e.model?.length && e.kind !== "pi.system") sinceFoldTokens += approxEntryTokens(e);
					}
					const ratioPre = est.tokens / limit;
					const st = ratioPre >= GENTLE_AT ? statusOf(entries, resolveProtection?.(Number(api.conversationId))) : undefined;
					// BC-P3: arbitration in statusOf already routes to consolidation when summary mass
					// dominates or T1 harvest stalls (upstream #8153 escalation intent, reviewer-corrected:
					// an unconditional 85-90% override flip-flopped pending-dominant chats).
					const sug = st?.suggestedFold;
					const suggestion = sug ? (sug.kind === "consolidate" ? `consolidate ${sug.foldCount} folds ${sug.startRef}–${sug.endRef} (~${sug.approxTokens} summary tokens)` : `${sug.startRef}–${sug.endRef} (${sug.entries} entries, ~${sug.approxTokens} tokens)`) : undefined;
					const enforceDisabled = resolveProtection?.(chatId)?.enforce === false;
					const prevEnforce = enforceDisabled ? undefined : enforceStates.get(chatId);
					const attemptsNow = prevEnforce ? countFoldAttempts(entries, prevEnforce.triggerEntryCount) : 0;
					// Latch re-arms only on an anchored sub-threshold estimate: unanchored estimates
					// understate (no system/tools anchor), so dropping the latch on one could
					// instantly re-lock an unlocked chat (reviewer finding 3).
					if (est.anchored && ratioPre < ENFORCE_AT) suppressedEnforce.delete(chatId);
					const suppressTrigger = suppressedEnforce.has(chatId) && ratioPre >= ENFORCE_AT;
					const ev = evaluateEnforcement(prevEnforce, { ratio: ratioPre, anchored: est.anchored, attempts: attemptsNow, entryCount: entries.length, disabled: enforceDisabled, limit, suppressTrigger });
					if (ev.next) enforceStates.set(chatId, ev.next);
					else enforceStates.delete(chatId);
					if (ev.released) suppressedEnforce.add(chatId);
					if (ev.justTriggered || ev.cleared || ev.stoppedNow || ev.released) console.log("bc-enforce chat=" + chatId + " event=" + (ev.justTriggered ? "triggered" : ev.cleared ? "cleared" : ev.released ? "released" : "stopped") + " ratio=" + ratioPre.toFixed(3) + " attempts=" + attemptsNow + " estTokens=" + est.tokens + " limit=" + limit);
					// Failure write-back below is identity-guarded: the awaited compaction is a long
					// window in which the owner may unlock (state deleted + suppression latched) or a
					// newer evaluation may replace the state — restoring the stale ev.next snapshot
					// would resurrect a just-unlocked lock (reviewer finding 1).
					if (ev.triggerFallback) {
						console.log("bc-enforce chat=" + chatId + " event=fallback ratio=" + ratioPre.toFixed(3) + " attempts=" + attemptsNow + " estTokens=" + est.tokens + " limit=" + limit);
						try {
							const ok = await options.onEnforceFallback?.(chatId, context, { ratio: ratioPre, limit, attempts: attemptsNow, estTokens: est.tokens, stopped: ev.next?.stopped ?? false });
							if (ok === false) {
								if (ev.next && enforceStates.get(chatId) === ev.next) enforceStates.set(chatId, { ...ev.next, fallbackRequested: false });
								console.log("bc-enforce chat=" + chatId + " event=fallback-failed attempts=" + attemptsNow + " error=no-conversation-handle");
							}
						} catch (err) {
							if (ev.next && enforceStates.get(chatId) === ev.next) enforceStates.set(chatId, { ...ev.next, fallbackRequested: false });
							console.log("bc-enforce chat=" + chatId + " event=fallback-failed attempts=" + attemptsNow + " error=" + (err instanceof Error ? err.message : String(err)));
						}
					}
					const text = ev.restricted ? enforcementNote({ estTokens: est.tokens, limit, attempts: attemptsNow, stopped: ev.next?.stopped ?? false, fallbackRequested: enforceStates.get(chatId)?.fallbackRequested ?? false }) : nudgeText(est.tokens, limit, { anchored: est.anchored, sinceFoldTokens, growthFloorTokens: Math.max(2000, Math.round(limit * 0.02)), lastFoldAdequate: st ? !st.stall : undefined, suggestion });
					{
						const ratio = est.tokens / limit;
						const band = ratio >= EMERGENCY_AT ? "emergency" : ratio >= GENTLE_AT ? "gentle" : "below";
						const decision = text !== undefined ? "sent" : band === "gentle" ? "suppressed-cadence" : "below-threshold";
						logNudgeDecision(chatId, band, decision, est.tokens, limit, est.anchored);
					}
					if (text !== undefined) {
						foldOrNudge = true;
						parts.push(text);
					}
				}
				// Last gate before the provider: nothing this hook (or a divergent stored transcript)
				// produced may reach pi-ai as an orphan tool result (see dropUnpairedToolResults).
				prepared = dropUnpairedToolResults(prepared);
				const changed = prepared.length !== request.messages.length || prepared.some((m, i) => m !== request.messages[i]);
				if (parts.length === 0) return changed ? { messages: prepared } : undefined;
				// Only now (a fold reminder or a nudge is present) is the ref range relevant to this request.
				if (foldOrNudge && refs.ordered.length > 0) parts.push(refNoteText(validRefRange(refs.ordered.length)));
				const note: Message = { role: "user", content: [{ type: "text", text: `[billion-context] ${parts.join(" ")}` }], timestamp: Date.now() };
				return { messages: [...prepared, note] };
			},
		}),
	];
}
