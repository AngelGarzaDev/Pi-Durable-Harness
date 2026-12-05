// search_context for Pi Durable (BC7). Searches every model-bearing transcript entry by ref, folded or not:
// folded originals are still findable so the model can decide what to decompress.
// Scoring is the kernel's idea in small form: stemmed tokens, term overlap, ties broken by newer ref.
// PORT: kernel search/index.ts uses a registered algorithm and role weights; this port uses one fixed scorer.
import { defineTool, type EntryRecord, type ConversationId, type Tx } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { assignEntryRefs } from "./refs.js";
import { activeFolds, allEntries } from "./tools.js";
import { tokenize } from "./tokenizer.js";

export const SEARCH_TOOL_NAME = "search_context";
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
	for (const f of activeFolds(entries)) {
		const range = `${f.data.startRef}–${f.data.endRef}`;
		for (const r of f.data.refs) foldOf.set(r, range);
	}
	const hits: SearchHit[] = [];
	for (const entry of refs.ordered) {
		const ref = refs.refOf.get(entry.id)!;
		const text = textOf(entry);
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

export const searchTool = defineTool({
	name: SEARCH_TOOL_NAME,
	description: "Search the conversation by words. Returns refs with snippets; folded refs say which fold holds them.",
	parameters: obj({ query: str({ minLength: 1, maxLength: 300 }) }),
	replay: "safe",
	async execute(args, api, context) {
		const conversationId: ConversationId = api.conversationId;
		const entries = await api.commit((tx: Tx) => allEntries(tx, conversationId), context);
		return { output: [{ type: "text" as const, text: formatHits(searchEntries(entries, args.query)) }], isError: false };
	},
});
