// DELEGATE-BUDGET: per-child budget reminders for delegate subagents.
// A hooks-only extension loaded ONLY in delegate children (selectionForChild adds it; applySettings
// removes it from top-level chats). At >=50/80/90% of the child's rounds-or-elapsed budget it appends
// one reminder line at the END of the outgoing request (request-only, never stored — the billion-context
// nudge pattern), so the child's system prompt bytes never change and its prompt-cache prefix survives.
// Hard gate: no budget record for this conversation id = no reminder ever, so a stray install in a
// top-level chat is inert.
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-durable";
import type { DelegateBudgetRecord } from "./settings.js";

export const BUDGET_EXTENSION = "delegate-budget";
export type BudgetFor = (childId: number) => DelegateBudgetRecord | undefined;
export type { DelegateBudgetRecord };

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((p) => (p as { type?: string })?.type === "text")
		.map((p) => (p as { text?: string }).text ?? "")
		.join("");
}

/**
 * Tool rounds used in the current run segment: assistant messages carrying at least one toolCall
 * (parallel calls in one message are still one round, matching maxTurns semantics), since the last
 * real user message. Injected bracket notes ([billion-context]/[delegate-budget]) never reset the
 * segment. Entries are the committed transcript, so folds cannot hide rounds.
 */
export function countSegmentRounds(entries: readonly { model?: unknown }[]): number {
	let rounds = 0;
	for (const entry of entries) {
		const msgs = Array.isArray(entry.model) ? (entry.model as { role?: string; stopReason?: string; content?: unknown }[]) : [];
		for (const m of msgs) {
			if (m.role === "user") {
				const text = messageText(m.content).trim();
				if (text && !text.startsWith("[billion-context]") && !text.startsWith("[delegate-budget]")) rounds = 0;
			} else if (m.role === "assistant" && m.stopReason !== "error" && m.stopReason !== "aborted") {
				if (Array.isArray(m.content) && m.content.some((p) => (p as { type?: string })?.type === "toolCall")) rounds++;
			}
		}
	}
	return rounds;
}

/** The reminder for the current band, or undefined below 50%. Pure: banding + text, no I/O. */
export function budgetReminder(record: DelegateBudgetRecord, rounds: number, now: number): { band: 50 | 80 | 90; text: string } | undefined {
	const total = record.deadline - record.startedAt;
	const elapsedPct = total > 0 ? ((now - record.startedAt) / total) * 100 : 0;
	const roundsPct = record.maxTurns > 0 ? (rounds / record.maxTurns) * 100 : 0;
	const pct = Math.max(elapsedPct, roundsPct);
	const minutesLeft = Math.max(0, Math.round((record.deadline - now) / 60000));
	const usage = `${rounds}/${record.maxTurns} tool rounds, about ${minutesLeft} min left`;
	if (pct >= 90)
		return {
			band: 90,
			text: `[delegate-budget] About 90% of your budget is used (${usage}). Finish your report now if you can; otherwise end your final message with the interim report and a last section headed NEEDS-MORE: listing the concrete work that remains — the parent can continue this same chat with more budget. Do not rush a shallow finish.`,
		};
	if (pct >= 80)
		return {
			band: 80,
			text: `[delegate-budget] About 80% of your budget is used (${usage}). Wrap up exploration and draft the report now.`,
		};
	if (pct >= 50)
		return {
			band: 50,
			text: `[delegate-budget] Half your budget is used (${usage}). Keep going, but start shaping your findings for the report.`,
		};
	return undefined;
}

async function allEntries(api: { entries: (...args: never[]) => Promise<{ items: never[]; next?: unknown }> }, context: never): Promise<{ model?: unknown }[]> {
	const out: { model?: unknown }[] = [];
	let cursor: string | undefined;
	for (let i = 0; i < 20; i++) {
		const page = await (api.entries as unknown as (...a: unknown[]) => Promise<{ items: { model?: unknown }[]; next?: string }>).call(api, { order: "ascending" }, 500, cursor, context);
		out.push(...page.items);
		if (!page.next || page.items.length === 0) break;
		cursor = page.next;
	}
	return out;
}

export function delegateBudgetHooks(budgetFor: BudgetFor) {
	// Highest band already sent per (child, run segment): each band is announced once per budget
	// chunk. In-memory only — a restart may re-announce the current band once, which is harmless.
	const sentBand = new Map<string, number>();
	return [
		hook(GenerationTask, {
			beforeRequest: async (request, api, context) => {
				const childId = Number(api.conversationId);
				const record = budgetFor(childId);
				if (!record) return undefined;
				const now = api.now();
				const entries = await allEntries(api as never, context as never);
				const rounds = countSegmentRounds(entries);
				const reminder = budgetReminder(record, rounds, now);
				if (!reminder) return undefined;
				const key = `${childId}:${record.startedAt}`;
				if (reminder.band <= (sentBand.get(key) ?? 0)) return undefined;
				// Bound the map's lifetime growth (one entry per child per chunk); clearing only risks a re-announce.
				if (sentBand.size > 1024) sentBand.clear();
				sentBand.set(key, reminder.band);
				const note = { role: "user" as const, content: [{ type: "text" as const, text: reminder.text }], timestamp: now };
				return { messages: [...request.messages, note] };
			},
		}),
	];
}

export function delegateBudgetExtension(options: { budgetFor: BudgetFor }) {
	return defineExtension({
		name: BUDGET_EXTENSION,
		hooks: delegateBudgetHooks(options.budgetFor),
	});
}

/** Removing this stub from a conversation switches budget reminders off there (top-level chats). */
export function delegateBudgetOffStub() {
	return defineExtension({ name: BUDGET_EXTENSION, tools: [] });
}
