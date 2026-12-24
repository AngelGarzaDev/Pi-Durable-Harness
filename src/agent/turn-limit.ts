// Turn-limit resume: when a run stops unanswered at Max tool rounds (settled reason "turn_limit") and the
// chat's keep-going switch is on, decide whether the task is progressing and may spend another round.
// Deterministic evidence first (obvious stuck stops with no model call), then a judge model call decides:
// PROGRESSING resumes with the judge's notes, FINISH asks for the final answer, STUCK stops. The judge is a
// gatekeeper, not a budget expander: every resume counts against the same per-request keep-going budget
// (countContinues in keep-going.ts), so a request runs at most (maxContinues + 1) rounds of maxTurns.
// Fail-closed: a judge error, timeout, or unparsable reply stops the run instead of resuming it.
// Every outcome is recorded as a kind-only "turn-limit-check" transcript entry before any resume is sent.
import { completeSimple } from "@earendil-works/pi-ai/compat";
import type { Message } from "@earendil-works/pi-ai";
import type { Conversation, Cursor, Submission } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { clampMaxContinues, countContinues, isContinuationText, TURN_LIMIT_MARK } from "./keep-going.js";

export { TURN_LIMIT_MARK };
export const TURN_LIMIT_CHECK_KIND = "turn-limit-check";
// How long the host waits for the judge before stopping the run (fail-closed).
export const JUDGE_TIMEOUT_MS = 90_000;
// Conservative deterministic thresholds: beyond these the work is plainly stuck and no judge is asked.
const REPEAT_STUCK_COUNT = 3;
const TAIL_ERROR_STUCK_COUNT = 5;

export type TurnLimitVerdict = "progressing" | "finish" | "stuck";
export type TurnLimitCheckVerdict = TurnLimitVerdict | "deterministic" | "cap" | "error" | "superseded";

export type TurnLimitCheckData = {
	verdict: TurnLimitCheckVerdict;
	reason?: string;
	notes?: string;
	continues: number;
	maxContinues: number;
	toolCalls?: number;
};

type ConvContext = Parameters<Conversation["submit"]>[1];
type ConvEntry = Awaited<ReturnType<Conversation["entries"]>>["items"][number];

export type TurnLimitDeps = {
	context: ConvContext;
	keepGoing: { get(conversationId: number): { on: boolean; maxContinues?: number }; effectiveOn(conversationId: number): boolean };
	reviews: { get(conversationId: number): { reviewerModel?: string; reviewerProvider?: string } };
	models: { getModel(provider: string, modelId: string): unknown };
};

// --- small message helpers (kept local so this module does not depend on review.ts internals) ---

function messageText(message: unknown): string {
	const msg = message as { content?: unknown } | undefined;
	if (!msg) return "";
	if (typeof msg.content === "string") return msg.content;
	if (!Array.isArray(msg.content)) return "";
	return msg.content.map((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).join("\n");
}

function answerText(message: unknown): string {
	const msg = message as { content?: unknown } | undefined;
	if (!msg || !Array.isArray(msg.content)) return "";
	return msg.content.map((b) => (b && typeof b === "object" && (b as { type?: unknown }).type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).join("");
}

function stableStringify(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
	if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
	const record = value as Record<string, unknown>;
	return `{${Object.keys(record).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(",")}}`;
}

function truncate(text: string, max: number): string {
	const flat = text.trim().replace(/\s+/g, " ");
	return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

type ToolCallBlock = { name: string; args: unknown };

function toolCallOf(block: unknown): ToolCallBlock | undefined {
	if (!block || typeof block !== "object") return undefined;
	const b = block as { type?: unknown; name?: unknown; arguments?: unknown };
	if (b.type !== "toolCall" || typeof b.name !== "string") return undefined;
	return { name: b.name, args: b.arguments ?? {} };
}

function toolCallsOf(message: Message): ToolCallBlock[] {
	const content = (message as { content?: unknown }).content;
	return Array.isArray(content) ? content.flatMap((b) => { const call = toolCallOf(b); return call ? [call] : []; }) : [];
}

function isToolResult(message: Message): boolean {
	return (message as { role?: unknown }).role === "toolResult";
}

function toolResultOf(message: Message): { name: string; isError: boolean } {
	const m = message as { toolName?: unknown; isError?: unknown };
	return { name: typeof m.toolName === "string" ? m.toolName : "tool", isError: m.isError === true };
}

// --- deterministic evidence (pure) ---

export type TurnLimitEvidence = {
	stuck: boolean;
	reason?: string;
	toolCalls: number;
	toolResults: number;
	errorResults: number;
	repeatedCall?: { name: string; count: number };
	tailErrorStreak: number;
};

export function assessEvidence(messages: readonly Message[]): TurnLimitEvidence {
	const signatures = new Map<string, { name: string; count: number }>();
	let toolCalls = 0;
	let toolResults = 0;
	let errorResults = 0;
	let streak = 0;
	for (const message of messages) {
		for (const call of toolCallsOf(message)) {
			toolCalls++;
			const signature = `${call.name} ${stableStringify(call.args)}`;
			const seen = signatures.get(signature);
			if (seen) seen.count++;
			else signatures.set(signature, { name: call.name, count: 1 });
		}
		if (isToolResult(message)) {
			toolResults++;
			if (toolResultOf(message).isError) {
				errorResults++;
				streak++;
			} else {
				streak = 0;
			}
		}
	}
	let repeated: { name: string; count: number } | undefined;
	for (const seen of signatures.values()) {
		if (!repeated || seen.count > repeated.count) repeated = seen;
	}
	const evidence: TurnLimitEvidence = { stuck: false, toolCalls, toolResults, errorResults, tailErrorStreak: streak };
	if (repeated && repeated.count >= REPEAT_STUCK_COUNT) {
		return { ...evidence, stuck: true, repeatedCall: repeated, reason: `The same tool call (${repeated.name}) ran ${repeated.count} times without the approach changing.` };
	}
	if (streak >= TAIL_ERROR_STUCK_COUNT) {
		return { ...evidence, stuck: true, reason: `The last ${streak} tool calls all failed.` };
	}
	if (repeated) evidence.repeatedCall = repeated;
	return evidence;
}

// --- judge prompt and verdict (pure) ---

function tailSummary(messages: readonly Message[], maxEvents: number): string[] {
	const events: string[] = [];
	for (const message of messages) {
		for (const call of toolCallsOf(message)) events.push(`call ${call.name} ${truncate(stableStringify(call.args), 160)}`);
		if (isToolResult(message)) {
			const result = toolResultOf(message);
			events.push(`result ${result.name} ${result.isError ? "ERROR" : "ok"} ${truncate(messageText(message), 240)}`);
		}
	}
	return events.slice(-maxEvents);
}

export function buildJudgePrompt(input: { request: string; evidence: TurnLimitEvidence; messages: readonly Message[] }): string {
	const { evidence } = input;
	const lines = [
		"You are checking whether a coding agent that ran out of tool rounds is making real progress on a task.",
		"The agent's run stopped without an answer. Decide whether spending another round of tool calls is worthwhile.",
		"",
		"Reply with ONE word on the first line, exactly one of:",
		"- PROGRESSING: the task is advancing and more tool rounds are likely to finish it. Follow the word with brief notes on what to do next, including anything not to retry.",
		"- STUCK: the agent is looping, repeating failed approaches, churning on busywork, or blocked. Follow the word with one short reason.",
		"- FINISH: the task looks complete already; the agent only needs one more round to give its final answer.",
		"Be strict. Plausible activity is not progress: repeated identical calls, repeated errors, and re-doing finished work are STUCK.",
		"If you are not sure, reply STUCK.",
		"",
		"The request:",
		truncate(input.request || "(request text not available)", 2000),
		"",
		`Evidence so far: ${evidence.toolCalls} tool calls, ${evidence.toolResults} results (${evidence.errorResults} errors), trailing error streak ${evidence.tailErrorStreak}` +
			(evidence.repeatedCall ? `, most repeated call ${evidence.repeatedCall.name} x${evidence.repeatedCall.count}` : "") +
			".",
		"",
		"Most recent tool activity (oldest first):",
		...tailSummary(input.messages, 12),
	];
	return lines.join("\n");
}

export function parseJudgeVerdict(text: string): { verdict: TurnLimitVerdict; notes: string } {
	const garbled = { verdict: "stuck" as const, notes: "The judge's reply was not understood, so the run was not continued." };
	const trimmed = text.trim();
	if (!trimmed) return garbled;
	const lines = trimmed.split("\n");
	const match = /^(PROGRESSING|STUCK|FINISH(?:ED)?)\b[:.\-]?\s*(.*)$/i.exec(lines[0].trim());
	if (!match) return garbled;
	const word = match[1].toUpperCase();
	const verdict: TurnLimitVerdict = word === "PROGRESSING" ? "progressing" : word === "STUCK" ? "stuck" : "finish";
	let notes = [match[2].trim(), ...lines.slice(1)].join("\n").trim();
	if (notes.length > 1500) notes = `${notes.slice(0, 1500)}…`;
	if (verdict === "stuck" && !notes) notes = "The judge decided the task is stuck and should not continue automatically.";
	return { verdict, notes };
}

export function continuationText(verdict: TurnLimitVerdict, notes: string): string {
	if (verdict === "finish") {
		return `${TURN_LIMIT_MARK} The previous round stopped at the tool-round limit, but the task looks complete.${notes ? ` Judge notes: ${notes}` : ""} Give your final answer now; if the task is complete, end your last line with only DONE.`;
	}
	return `${TURN_LIMIT_MARK} The previous round stopped at the tool-round limit. Continue the task from where it left off; do not repeat work that already succeeded.${notes ? ` Judge notes: ${notes}` : ""}`;
}

// --- transcript check entries ---

// The newest turn-limit check that belongs to the current request (i.e. after the latest real user message),
// in transcript order. Used by the server to name the cap/stuck reason in the failure notice.
export function latestTurnLimitCheck(entries: readonly { kind?: unknown; data?: unknown; model?: unknown }[] | undefined): TurnLimitCheckData | undefined {
	if (!entries) return undefined;
	let current: TurnLimitCheckData | undefined;
	for (const entry of entries) {
		if (entry.kind === "pi.user") {
			const text = messageText(Array.isArray(entry.model) ? entry.model[0] : undefined);
			if (!isContinuationText(text)) current = undefined;
		} else if (entry.kind === TURN_LIMIT_CHECK_KIND) {
			const data = entry.data as TurnLimitCheckData | undefined;
			if (data && typeof data === "object" && typeof data.verdict === "string") current = data;
		}
	}
	return current;
}

// --- the host loop ---

export type Segment = {
	messages: Message[];
	userTextsNewestFirst: string[];
	requestText: string;
	boundaryId: unknown;
};

/**
 * Collect the current request segment (newest first) by paging transcript entries until the
 * latest real user message (the boundary) is found, bounded like the keep-going hook's
 * `collectUserTextsNewestFirst` (200 pages). The old single 1000-entry page silently missed
 * the boundary in long transcripts: request text came back empty and continue counts were
 * wrong, so a progressing run could be stopped (or the cap misjudged) with no error.
 */
export async function collectTurnLimitSegment(
	fetchPage: (cursor: Cursor | undefined) => Promise<{ readonly items: readonly ConvEntry[]; readonly next?: Cursor }>,
): Promise<Segment> {
	const userTextsNewestFirst: string[] = [];
	const newestFirst: Message[] = [];
	let requestText = "";
	let boundaryId: unknown;
	let found = false;
	let cursor: Cursor | undefined;
	for (let pageNo = 0; pageNo < 200 && !found; pageNo++) {
		const page = await fetchPage(cursor);
		for (const entry of page.items) {
			const message = entry.model?.[0];
			if (entry.kind === "pi.user") userTextsNewestFirst.push(messageText(message));
			if (message) newestFirst.push(message);
			if (entry.kind === "pi.user") {
				const text = messageText(message);
				if (!isContinuationText(text)) {
					requestText = text;
					boundaryId = entry.id;
					found = true;
					break;
				}
			}
		}
		if (found) break;
		cursor = page.next;
		if (cursor === undefined || page.items.length === 0) break;
	}
	return { messages: newestFirst.reverse(), userTextsNewestFirst, requestText, boundaryId };
}

async function fetchSegment(conv: Conversation, context: ConvContext): Promise<Segment> {
	return collectTurnLimitSegment((cursor) => conv.entries({ order: "descending" }, 200, cursor, context));
}

async function recordCheck(conv: Conversation, context: ConvContext, data: TurnLimitCheckData): Promise<void> {
	const entry: Record<string, JsonValue> = { verdict: data.verdict, continues: data.continues, maxContinues: data.maxContinues };
	if (data.reason) entry.reason = data.reason;
	if (data.notes) entry.notes = data.notes;
	if (data.toolCalls !== undefined) entry.toolCalls = data.toolCalls;
	const settled = await (await conv.submit({ type: "write", entry: { kind: TURN_LIMIT_CHECK_KIND, data: entry } }, context)).wait(context);
	if (settled.status !== "done") throw new Error(`turn-limit check entry was not recorded (${settled.reason})`);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	const timed = Promise.race([
		promise,
		new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("judge timed out")), ms)),
	]);
	// The underlying call may still settle after a lost race; keep its rejection handled.
	promise.catch(() => {});
	return timed;
}

async function runJudge(conv: Conversation, segment: Segment, evidence: TurnLimitEvidence, deps: TurnLimitDeps): Promise<{ verdict: TurnLimitVerdict; notes: string }> {
	const rev = deps.reviews.get(Number(conv.id));
	const agent = await conv.agent(deps.context);
	const provider = rev.reviewerProvider ?? agent.model?.provider ?? "anthropic";
	const modelId = rev.reviewerModel ?? agent.model?.modelId;
	if (!modelId) throw new Error("no judge model is available");
	const model = deps.models.getModel(provider, modelId);
	if (!model) throw new Error("judge model could not be resolved");
	const prompt = buildJudgePrompt({ request: segment.requestText, evidence, messages: segment.messages });
	const reply = await withTimeout(
		completeSimple(model as never, { messages: [{ role: "user", content: prompt, timestamp: Date.now() }] } as never, { timeoutMs: JUDGE_TIMEOUT_MS } as never),
		JUDGE_TIMEOUT_MS + 15_000,
	);
	if (reply.stopReason === "error" || reply.stopReason === "aborted") throw new Error(`judge stopped with ${reply.stopReason}`);
	return parseJudgeVerdict(answerText(reply));
}

// Follows one submission: while it settles unanswered at the turn limit and keep-going is on, run the
// checks above and resume (counting each resume against the shared budget) or stop with a recorded reason.
export async function processTurnLimitSubmission(conv: Conversation, first: Submission, deps: TurnLimitDeps): Promise<void> {
	let current = first;
	for (;;) {
		const settled = await current.wait(deps.context);
		if (settled.status !== "unanswered" || settled.reason !== "turn_limit") return;
		const kg = deps.keepGoing.get(Number(conv.id));
		if (!deps.keepGoing.effectiveOn(Number(conv.id))) return;
		const maxContinues = clampMaxContinues(kg.maxContinues);
		const segment = await fetchSegment(conv, deps.context);
		const continues = countContinues(segment.userTextsNewestFirst);
		if (continues >= maxContinues) {
			await recordCheck(conv, deps.context, { verdict: "cap", continues, maxContinues });
			return;
		}
		const evidence = assessEvidence(segment.messages);
		if (evidence.stuck) {
			await recordCheck(conv, deps.context, { verdict: "deterministic", reason: evidence.reason ?? "The work looked stuck.", continues, maxContinues, toolCalls: evidence.toolCalls });
			return;
		}
		let judged: { verdict: TurnLimitVerdict; notes: string };
		try {
			judged = await runJudge(conv, segment, evidence, deps);
		} catch {
			await recordCheck(conv, deps.context, { verdict: "error", reason: "The progress check could not run, so the run was not continued.", continues, maxContinues, toolCalls: evidence.toolCalls });
			return;
		}
		if (judged.verdict === "stuck") {
			await recordCheck(conv, deps.context, { verdict: "stuck", reason: judged.notes, continues, maxContinues, toolCalls: evidence.toolCalls });
			return;
		}
		// Before spending the next round: the switch may have been turned off, and a new real message
		// makes this resume stale (it would land after, and count against, the wrong request).
		if (!deps.keepGoing.effectiveOn(Number(conv.id))) {
			await recordCheck(conv, deps.context, { verdict: "superseded", reason: "Keep going was turned off or voice mode was on while the progress check ran.", continues, maxContinues });
			return;
		}
		const again = await fetchSegment(conv, deps.context);
		const continuesNow = countContinues(again.userTextsNewestFirst);
		if (again.boundaryId !== segment.boundaryId) {
			await recordCheck(conv, deps.context, { verdict: "superseded", reason: "A new message arrived while the progress check ran.", continues: continuesNow, maxContinues });
			return;
		}
		if (continuesNow >= maxContinues) {
			await recordCheck(conv, deps.context, { verdict: "cap", continues: continuesNow, maxContinues });
			return;
		}
				if (!deps.keepGoing.effectiveOn(Number(conv.id))) {
			await recordCheck(conv, deps.context, { verdict: "superseded", reason: "Keep going was turned off or voice mode was on while the progress check ran.", continues: continuesNow, maxContinues });
			return;
		}
await recordCheck(conv, deps.context, { verdict: judged.verdict, notes: judged.notes || undefined, continues: continuesNow, maxContinues, toolCalls: evidence.toolCalls });
		current = await conv.submit({ type: "input", content: continuationText(judged.verdict, judged.notes), whenBusy: "followUp" }, deps.context);
	}
}

// Watches submissions for one server: at most one loop per conversation; a submission that arrives while a
// loop is running is queued and processed when the loop finishes. Never throws into the caller.
export function createTurnLimitWatcher(deps: TurnLimitDeps): (conv: Conversation, submission: Submission) => void {
	const active = new Set<string>();
	const pending = new Map<string, { conv: Conversation; submission: Submission }>();
	const drain = async (key: string, conv: Conversation, first: Submission): Promise<void> => {
		let currentConv = conv;
		let current = first;
		for (;;) {
			try {
				await processTurnLimitSubmission(currentConv, current, deps);
			} catch {
				// A failed watch must not break the chat; the run's own failure notice still shows.
			}
			const next = pending.get(key);
			if (!next) break;
			pending.delete(key);
			currentConv = next.conv;
			current = next.submission;
		}
		active.delete(key);
	};
	return (conv, submission) => {
		const key = String(conv.id);
		if (active.has(key)) {
			pending.set(key, { conv, submission });
			return;
		}
		active.add(key);
		void drain(key, conv, submission);
	};
}
