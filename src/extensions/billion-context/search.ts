// search_context for Pi Durable (BC7). Searches every model-bearing transcript entry by ref, folded or not:
// folded originals are still findable so the model can decide what to decompress.
// Scoring is the kernel's idea in small form: stemmed tokens, term overlap, ties broken by newer ref.
// PORT: kernel search/index.ts uses a registered algorithm and role weights; this port uses one fixed scorer.
import { defineTool, type EntryRecord, type ConversationId, type Tx } from "@earendil-works/pi-durable";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import { assignEntryRefs } from "./refs.js";
import { activeFolds, allEntries } from "./tools.js";
import { tokenize } from "./tokenizer.js";

export const SEARCH_TOOL_NAME = "search_context";
export const RETRIEVE_TOOL_NAME = "acp_retrieve";
export const RETRIEVE_MAX_CHARS = 50000;
export const SEARCH_LIMIT = 8;
const SNIPPET = 160;

export interface SearchHit {
	ref: string;
	score: number;
	folded: string | undefined; // the fold's summary ref range when this entry is inside a fold
	snippet: string;
}

export function textOf(entry: EntryRecord): string {
	const out: string[] = [];
	for (const m of entry.model ?? []) {
		const c = (m as { content?: unknown }).content;
		if (typeof c === "string") out.push(c);
		else if (Array.isArray(c))
			for (const block of c) {
				const b = block as { type?: string; text?: string; name?: string; arguments?: unknown };
				if (b.type === "text" && b.text) out.push(b.text);
				else if (b.type === "toolCall") out.push(`${b.name ?? ""} ${JSON.stringify(b.arguments ?? {})}`);
			}
	}
	return out.join("\n");
}

/** Ranks model-bearing entries against the query. Folded entries are included; their fold is reported. */
export function searchEntries(entries: readonly EntryRecord[], query: string, limit = SEARCH_LIMIT): SearchHit[] {
	const terms = new Set(tokenize(query, { stem: true }));
	if (terms.size === 0) return [];
	const refs = assignEntryRefs(entries);
	const foldOf = new Map<string, string>();
	const summaryOf = new Map<string, string>();
	for (const f of activeFolds(entries)) {
		const range = `${f.data.startRef}–${f.data.endRef}`;
		for (const r of f.data.refs) foldOf.set(r, range);
		// P1c/F: the fold summary is what the model actually sees for folded material, so index it at
		// the fold's first ref (where the summary message lands in the request). A word that only made
		// it into the summary still finds the fold; the originals stay searchable too.
		if (f.data.refs[0] && f.data.summary) summaryOf.set(f.data.refs[0], f.data.summary);
	}
	const hits: SearchHit[] = [];
	for (const entry of refs.ordered) {
		const ref = refs.refOf.get(entry.id)!;
		const extra = summaryOf.get(ref);
		const text = extra ? `${textOf(entry)}\n${extra}` : textOf(entry);
		const tokens = tokenize(text, { stem: true });
		const counts = new Map<string, number>();
		for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
		let score = 0;
		for (const t of terms) score += Math.min(counts.get(t) ?? 0, 3);
		if (score === 0) continue;
		const at = text.toLowerCase().indexOf(query.toLowerCase().slice(0, 20));
		const start = Math.max(0, at >= 0 ? at - 40 : 0);
		hits.push({ ref, score: score / Math.sqrt(tokens.length + 1), folded: foldOf.get(ref), snippet: text.slice(start, start + SNIPPET).replace(/\s+/g, " ") });
	}
	hits.sort((a, b) => b.score - a.score || (a.ref < b.ref ? 1 : -1));
	return hits.slice(0, limit);
}

export function formatHits(hits: readonly SearchHit[]): string {
	if (hits.length === 0) return "No matches.";
	return hits
		.map((h) => `${h.ref}${h.folded ? ` (folded in ${h.folded}, decompress to read)` : ""}: ${h.snippet}`)
		.join("\n");
}

/** P1e CCR retrieve: full text of one entry by ref (originals always live in the transcript). */
export function retrieveEntryText(entries: readonly EntryRecord[], ref: string, maxChars = RETRIEVE_MAX_CHARS, offset = 0): { text: string; totalChars: number; truncated: boolean; offset: number } | undefined {
	const hit = assignEntryRefs(entries).entryOf.get(ref.trim().toLowerCase());
	if (!hit) return undefined;
	const full = textOf(hit) || JSON.stringify(hit.model ?? "");
	const cap = Math.max(0, Math.floor(maxChars));
	const start = Math.min(full.length, Math.max(0, Math.floor(offset)));
	return { text: full.slice(start, start + cap), totalChars: full.length, truncated: full.length > start + cap, offset: start };
}

export const retrieveTool = defineTool({
	name: RETRIEVE_TOOL_NAME,
	description:
		"Read one transcript entry's extracted text by its canonical padded ref (e.g. m00001, for a large tool result elided in this request): extracted string/text/toolCall content, with JSON only when that extraction is empty. Works on folded entries without decompressing. Originals stay in the transcript; output is capped at 50,000 chars per call — pass offset (a character offset) to page through the rest.",
	parameters: obj({ ref: str({ minLength: 2, maxLength: 12 }), offset: opt(num()) }),
	replay: "safe",
	async execute(args, api, context) {
		const conversationId: ConversationId = api.conversationId;
		const entries = await api.commit((tx: Tx) => allEntries(tx, conversationId), context);
		const offset = typeof args.offset === "number" && Number.isFinite(args.offset) ? args.offset : 0;
		const got = retrieveEntryText(entries, args.ref, RETRIEVE_MAX_CHARS, offset);
		if (!got) return { output: [{ type: "text" as const, text: `No entry with ref ${args.ref}.` }], isError: true };
		const note = got.truncated ? `\n…[truncated ${got.totalChars - (got.offset + got.text.length)} chars — call acp_retrieve(ref: "${args.ref}", offset: ${got.offset + got.text.length}) to continue]` : "";
		return { output: [{ type: "text" as const, text: got.text + note }], isError: false };
	},
});

export const searchTool = defineTool({
	name: SEARCH_TOOL_NAME,
	description: "Stemmed keyword search (not exact-phrase) over ref-bearing entries, including folded originals and fold summaries. Returns up to 8 ranked refs with 160-char snippets; folded refs say which fold holds them.",
	parameters: obj({ query: str({ minLength: 1, maxLength: 300 }) }),
	replay: "safe",
	async execute(args, api, context) {
		const conversationId: ConversationId = api.conversationId;
		const entries = await api.commit((tx: Tx) => allEntries(tx, conversationId), context);
		return { output: [{ type: "text" as const, text: formatHits(searchEntries(entries, args.query)) }], isError: false };
	},
});
