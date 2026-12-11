// acp_rule rules for the billion-context port: persistent instructions the model leaves for itself,
// replayed from transcript entries (same pattern as folds, see folds.ts). Rule entries carry NO
// model messages, so assigning refs (refs.ts) never shifts when a rule is added or removed.
// A fork copies a transcript prefix, so it inherits exactly the rules added before the anchor.
import type { EntryRecord } from "@earendil-works/pi-durable";

export const RULE_KIND = "bc.rule";
export const RULE_REMOVE_KIND = "bc.rule.remove";
export const MAX_RULES = 50;
export const MAX_RULE_TEXT = 300;

export type RuleRecord = { id: string; text: string };

export type RuleData = RuleRecord;
export type RuleRemoveData = { id: string };

function ruleNumber(id: string): number {
	const m = /^rule(\d+)$/.exec(id);
	return m ? Number(m[1]) : 0;
}

const RULE_ID = /^rule\d+$/;

/**
 * Active rules after replaying every entry in transcript order (entries MUST be oldest-first, as
 * every caller passes them — replaying newest-first would resurrect removed rules): a bc.rule
 * entry appends its rule unless an active rule already has identical text (then it is recorded but
 * not duplicated); a bc.rule entry reusing an active id supersedes that copy; a bc.rule.remove
 * entry drops EVERY active copy of its id, so a hand-made duplicate can never survive removal.
 * nextId is 1 + the largest rule number over ALL bc.rule entries ever (including removed and
 * deduped ones), so ids are monotonic and never re-issued. Replay is defensive about hand-made or
 * corrupt entries the tool would never write: malformed ids, empty/over-length texts, and rules
 * past the active cap are skipped (their ids still advance nextId).
 */
export function rulesState(entries: readonly EntryRecord[]): { rules: RuleRecord[]; nextId: number } {
	const rules: RuleRecord[] = [];
	let maxSeen = 0;
	for (const e of entries) {
		if (e.kind === RULE_KIND && e.data) {
			const data = e.data as unknown as Partial<RuleRecord>;
			if (typeof data.id !== "string" || typeof data.text !== "string" || !RULE_ID.test(data.id)) continue;
			maxSeen = Math.max(maxSeen, ruleNumber(data.id));
			const text = data.text.trim();
			if (!text || text.length > MAX_RULE_TEXT) continue;
			if (rules.some((r) => r.text === text)) continue;
			const dup = rules.findIndex((r) => r.id === data.id);
			if (dup >= 0) rules.splice(dup, 1);
			if (rules.length >= MAX_RULES) continue;
			rules.push({ id: data.id, text });
		} else if (e.kind === RULE_REMOVE_KIND && e.data) {
			const id = (e.data as unknown as Partial<RuleRemoveData>).id;
			if (typeof id !== "string") continue;
			for (let i = rules.length - 1; i >= 0; i--) if (rules[i]!.id === id) rules.splice(i, 1);
		}
	}
	return { rules, nextId: maxSeen + 1 };
}

/** Trims rule text; rejects empty text and text over MAX_RULE_TEXT chars. */
export function validateRuleText(
	text: string,
): { ok: true; text: string } | { ok: false; error: string } {
	const trimmed = text.trim();
	if (!trimmed) return { ok: false, error: "Rule text is empty." };
	if (trimmed.length > MAX_RULE_TEXT)
		return { ok: false, error: `Rule text is too long: ${trimmed.length} chars (max ${MAX_RULE_TEXT}).` };
	return { ok: true, text: trimmed };
}

/** Deterministic prompt lines (`- rule1: ...`) in insertion order; empty string when there are none.
 *  Text is collapsed to one line so a stored newline can never forge extra `- ruleN:` lines. */
export function formatRulesForPrompt(rules: readonly RuleRecord[]): string {
	return rules.map((r) => `- ${r.id}: ${r.text.replace(/\s+/g, " ").trim()}`).join("\n");
}
