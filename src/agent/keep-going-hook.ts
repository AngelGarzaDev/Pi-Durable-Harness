// Keep-going loop, wired into a run. Per chat, on by default for 1 extra round (chat-state backend kind "keepGoing";
// a missing entry means on/1, an explicit on:false stays off). The decision itself is
// in keep-going.ts; this file stores the per-chat switch, reads the transcript, and records why a run stopped.
import type { ChatStateBackend } from "../chats/chat-state-db.js";
import { sharedChatStateBackend } from "../chats/chat-state-shared.js";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { defineExtension, defineTask, GenerationTask, hook, hookTask, type Cursor, type EntryRecord, type YieldDecision } from "@earendil-works/pi-durable";
import { answerText, textOf } from "./review.js";
import { countContinues, decideKeepGoing, DEFAULT_MAX_CONTINUES, isContinuationText, KEEP_GOING_EXTENSION, KEEP_GOING_STOP_KIND, KEEP_GOING_TEXT, stopLabel, type KeepGoingDecision } from "./keep-going.js";

export { KEEP_GOING_STOP_KIND };

export type ChatKeepGoing = { on: boolean; maxContinues?: number };
type KeepGoingFile = Record<string, ChatKeepGoing>;

export class KeepGoingSettings {
	constructor(
		private readonly dataDir: string,
		private backend?: ChatStateBackend,
	) {}

	private readonly voiceHeld = new Map<number, Set<unknown>>();

	private resolveBackend(): ChatStateBackend {
		this.backend ??= sharedChatStateBackend(this.dataDir);
		return this.backend;
	}

	private all(): KeepGoingFile {
		return Object.fromEntries(this.resolveBackend().loadKind("keepGoing")) as KeepGoingFile;
	}
	get(conversationId: number): ChatKeepGoing {
		const entry = this.all()[String(conversationId)];
		return {
			// No entry = the new default (on, 1 round). Only an explicit false turns a chat off.
			on: entry?.on !== false,
			maxContinues: typeof entry?.maxContinues === "number" ? entry.maxContinues : DEFAULT_MAX_CONTINUES,
		};
	}
	isOn(conversationId: number): boolean {
		return this.get(conversationId).on;
	}
	setVoiceHold(conversationId: number, held: boolean, owner?: unknown): void {
		const token = owner ?? null;
		if (held) {
			let owners = this.voiceHeld.get(conversationId);
			if (!owners) { owners = new Set(); this.voiceHeld.set(conversationId, owners); }
			owners.add(token);
		} else {
			const owners = this.voiceHeld.get(conversationId);
			if (owners) {
				owners.delete(token);
				if (owners.size === 0) this.voiceHeld.delete(conversationId);
			}
		}
	}
	clearVoiceHoldForOwner(owner: unknown): void {
		for (const [conversationId, owners] of this.voiceHeld) {
			owners.delete(owner);
			if (owners.size === 0) this.voiceHeld.delete(conversationId);
		}
	}
	isVoiceHeld(conversationId: number): boolean {
		return (this.voiceHeld.get(conversationId)?.size ?? 0) > 0;
	}
	effectiveOn(conversationId: number): boolean {
		return this.isOn(conversationId) && !this.isVoiceHeld(conversationId);
	}
	update(conversationId: number, patch: { on?: boolean; maxContinues?: number | null }): ChatKeepGoing {
		const current = this.get(conversationId);
		const next: ChatKeepGoing = { on: patch.on ?? current.on, maxContinues: current.maxContinues };
		if (patch.maxContinues !== undefined) next.maxContinues = patch.maxContinues ?? DEFAULT_MAX_CONTINUES;
		this.resolveBackend().put("keepGoing", String(conversationId), next);
		return next;
	}
}

// Pure: what the hook does with a finished answer. Returns undefined to let the run end without a note.
export function keepGoingYield(input: { answer: string; userTextsNewestFirst: string[]; maxContinues?: number }): KeepGoingDecision {
	return decideKeepGoing({
		answer: input.answer,
		continuesSoFar: countContinues(input.userTextsNewestFirst),
		maxContinues: input.maxContinues ?? DEFAULT_MAX_CONTINUES,
	});
}

// Collects user texts newest-first, paging backwards through the transcript until the newest real
// (non-continuation) request is in hand (BUG-06) or the history runs out. Reading only the newest 50
// entries missed the real request on tool-heavy rounds, so countContinues saw only continuations and
// the loop never stopped. Pages are capped so a chat with no real request on record still terminates.
export async function collectUserTextsNewestFirst(
	fetchPage: (cursor: Cursor | undefined) => Promise<{ readonly items: readonly EntryRecord[]; readonly next?: Cursor }>,
): Promise<string[]> {
	const texts: string[] = [];
	let cursor: Cursor | undefined;
	for (let pageNo = 0; pageNo < 200; pageNo++) {
		const page = await fetchPage(cursor);
		for (const entry of page.items) if (entry.kind === "pi.user") texts.push(textOf(entry.model?.[0]));
		if (texts.some((t) => !isContinuationText(t))) break;
		cursor = page.next;
		if (cursor === undefined) break;
	}
	return texts;
}

type StopInput = { reason: "done" | "cap" | "empty" | "awaiting" };
type StopState = { phase: "note" };

// Writes the stop reason into the transcript. Completes without a continue, so the run ends.
export const KeepGoingStopTask = defineTask<StopInput, StopState, YieldDecision, object>({
	name: "keep-going-stop",
	version: 1,
	initial: () => ({ phase: "note" }),
	phases: {
		note: async (task, runtime, context) => {
			const handle = (await runtime.conversation(runtime.conversationId, context))!;
			return runtime.commit(async (tx) => {
				await handle.admit(tx, {
					type: "write",
					entry: { kind: KEEP_GOING_STOP_KIND, data: { reason: task.input.reason, text: stopLabel(task.input.reason) } },
				});
				return { status: "terminal", outcome: { status: "completed", result: {} } };
			}, context);
		},
	},
	abort: async (_task, runtime, context) => {
		await runtime.commit(() => ({ status: "terminal", outcome: { status: "failed", error: { message: "keep-going note aborted" } } }), context);
	},
});

export function keepGoingExtension(settings: KeepGoingSettings) {
	return defineExtension({
		name: KEEP_GOING_EXTENSION,
		tasks: [KeepGoingStopTask],
		hooks: [
			hook(GenerationTask, {
				onYield: async (answer: AssistantMessage, api, context) => {
					if (!settings.effectiveOn(api.conversationId)) return undefined;
					const texts = await collectUserTextsNewestFirst((cursor) => api.entries({ order: "descending" }, 50, cursor, context));
					const decision = keepGoingYield({
						answer: answerText(answer),
						userTextsNewestFirst: texts,
						maxContinues: settings.get(api.conversationId).maxContinues,
					});
					if ("continue" in decision) return { kind: "continue", continue: KEEP_GOING_TEXT };
					return { kind: "tasks", tasks: [hookTask(KeepGoingStopTask, { reason: decision.stop })] };
				},
			}),
		],
	});
}
