// The `delegate` tool (D5/D6): spawns a task-owned child conversation (Pi Durable 1.9.0
// "Abort and Subagents" pattern), gives it the role's instructions, submits the task with a
// settled-notification, and parks until the child answers or the deadline passes. The child
// starts as a copy of the parent's agent (model, extensions, tools, cwd), so it inherits the
// parent chat's permissions exactly — everything the parent selected stays selected, and
// everything the parent removed stays removed. The removals are this `delegate` extension
// itself (subagents cannot create subagents — no inception) and `keep-going` (the DONE-marker
// loop is a top-level chat's final-answer protocol, not a tool or permission; a child id has no
// keep-going settings entry, so the default-on hook would continue the child after its report
// and the answer would degrade to a closing-only/bare-DONE final message — see selectionForChild).
// Its file/shell tools run in the
// runner via the same RemoteExecutionEnv as the parent, so no new credentials.
import { AgentDoc, LiveDoc, configure, defineExtension, defineSignal, defineTask, defineTool, SubmissionSettled } from "@earendil-works/pi-durable";
import type { ConversationId, Cursor, TaskRecord, TaskRuntime, Tx } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { bool, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import { DELEGATE_ROLE_SPECS, DELEGATE_ROLES, delegateRoleSpec } from "./roles.js";
import { endsWithDone, KEEP_GOING_EXTENSION } from "../../agent/keep-going.js";
import { BUDGET_EXTENSION } from "./budget.js";
import type { DelegateBudgetRecord } from "./settings.js";

export const DELEGATE_TOOL_NAME = "delegate";
export const DELEGATE_WAIT_TOOL_NAME = "delegate_wait";
export const DELEGATE_CANCEL_TOOL_NAME = "delegate_cancel";
export const DELEGATE_CONTINUE_TOOL_NAME = "delegate_continue";
/** DELEGATE-BUDGET: one continuation chunk — fresh rounds (maxTurns is per-run) and fresh minutes on the SAME child chat. */
export const CONTINUE_MAX_TURNS = 25;
export const CONTINUE_TIMEOUT_MS = 5 * 60 * 1000;
/** Hard cap on continuations per child: the parent must eventually accept the report or start fresh. */
export const CHILD_MAX_CONTINUATIONS = 2;
export const DELEGATE_EXTENSION = "delegate";
/** Anchor/reporter task kinds for background runs (Phase 2). The anchor tasks are the run registry. */
export const DELEGATE_ANCHOR_TASK = "delegate-anchor";
export const DELEGATE_REPORTER_TASK = "delegate-reporter";
/** Data-only receipt entry kind (DELEGATE-FOLD D1): one finished run's full result, appended to the parent conversation in the same commit that finishes its anchor. No model payload, so folds/compaction can never hide it from a raw scanEntries lookup. */
export const DELEGATE_RESULT_ENTRY_KIND = "delegate.result";
/** How often delegate_wait re-checks its anchor while parked. The reporter still delivers promptly. */
export const DELEGATE_WAIT_POLL_MS = 1000;
/** `delegate_cancel` delivers this to the run's anchor task (early signals are kept until it sleeps). */
export const DelegateCancelledSignal = defineSignal({ name: "delegate.cancelled", version: 1, schema: obj({ runId: str({ minLength: 1 }) }) });
/** The signal key (and limiter key) for one parked foreground delegate call, by its tool task id. */
export function foregroundCancelKey(taskId: number | string): string {
	return `fg:${taskId}`;
}
/** Inline answer cap (owner decision m00159): head plus a pointer to the full child transcript.
 * Must stay below CCR_ELIDE_CHARS (billion-context elision, 12000) with room for the closing
 * line, or every capped answer is elided to a placeholder (ANSWER-CAP). */
export const DELEGATE_MAX_ANSWER_CHARS = 11500;
export const DELEGATE_DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const SETTLED_KEY = "answered";

export interface DelegateToolOptions {
	/** Register a new child conversation id with its parent's folder (D4; harness/server own the maps). `agent` is the spawn spec's role. */
	onChildCreated?: (childId: string, parentId: string, agent: string) => void;
	/** Hard deadline per delegate run. Default 10 minutes (owner decision). Tests inject small values. */
	timeoutMs?: number;
	/**
	 * The global cap on simultaneously running subagents (Settings > General > "Max subagents").
	 * A number, or a getter re-read at each spawn (the harness passes DelegateSettings.maxRunning so
	 * saving the setting applies at once). Default: the settings default (4) via DEFAULT_MAX_SUBAGENTS.
	 */
	maxSubagents?: number | (() => number);
	/**
	 * Bug E: whether the parent chat was explicitly stopped (the Stop button). Read by the
	 * reporter at report time; a stopped parent parks the report instead of admitting its steer.
	 * A getter that throws is fail-open (the report is admitted) so a broken store cannot strand it.
	 */
	isStopped?: (parentId: string | number) => boolean;
	/** DELEGATE-BUDGET: read a child's budget record (spawned budget, continuation count). Absent = delegate_continue refuses. */
	budgetFor?: (childId: string) => DelegateBudgetRecord | undefined;
	/** DELEGATE-BUDGET: record/reset a child's budget at spawn and at each continuation. */
	onChildBudget?: (childId: string, record: DelegateBudgetRecord) => void;
}

/**
 * In-process count of subagents currently running (foreground parked calls and background runs),
 * across all chats. A spawn whose key is already held (a replay-safe rerun) reuses its slot; a
 * spawn at the cap is refused. The harness installs this extension once per process, so one
 * limiter per install is the app-wide count. A restart starts at zero even if children from
 * before it are still finishing — the cap is a spawn gate, not an after-restart invariant.
 */
export class DelegateLimiter {
	private held = new Set<string>();
	constructor(private readonly max: () => number) {}
	/** Take a slot for `key`. False when the cap is already reached by other runs. */
	tryAcquire(key: string): boolean {
		if (this.held.has(key)) return true;
		if (this.held.size >= normalizeMaxSubagents(this.max())) return false;
				this.held.add(key);
		return true;
	}
	release(key: string): void {
		this.held.delete(key);
	}
	get size(): number {
		return this.held.size;
	}
}

function normalizeMaxSubagents(value: number | undefined): number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1 ? value : 4;
}

/** The refusal a spawn over the cap gets: an error result the model can act on (wait, retry, or do it itself). */
export function delegateLimitText(limit: number, running: number): string {
	return `Maximum subagents running (${limit}) reached: ${running} subagent(s) are already running. Wait for one to finish (delegate_wait), or do this work yourself, then retry.`;
}

type ParkCheckpoint = { childId: number | string; deadline: number; agent?: string };

function stub(name: string) {
	return defineExtension({ name, tools: [] });
}

/** Extensions removed from every delegate child on top of the parent's own selection. */
const CHILD_REMOVED_EXTENSIONS = [DELEGATE_EXTENSION, KEEP_GOING_EXTENSION];

/**
 * The child's extension selection with `delegate` and `keep-going` removed, preserving the
 * parent's selection. configure() replaces the stored selection as a whole, so passing only
 * {remove:[delegate]} would silently drop the parent's own removals (disabled MCP servers, the
 * browser stub, no-tools, ...) that the task-owned copy just carried over. Merge instead: an
 * explicit list loses the names, an add/remove object gains them in remove, and no selection
 * (default: everything installed) gains a remove list with just them.
 *
 * `keep-going` is removed because its onYield hook is default-on for a conversation id with no
 * settings entry — which every child id is — while the child never gets the KEEP_GOING_PROMPT
 * DONE rule (its instructions are the role prompt). The hook therefore continued every child
 * once after its report; the child's continuation answer was a closing line / bare DONE, and
 * extraction returns the newest assistant message, so the report never reached the parent
 * (the repeated bare-DONE delegate failures in docs/agents/STATE.md/NOTES.md, 2026-12-11).
 */
export function selectionForChild(selection: unknown) {
	// DELEGATE-BUDGET: the child also gains the budget-reminder extension (a stub name here resolves to
	// the installed real extension in the harness registry); strip it from the parent's remove list first
	// (top-level chats carry the off-stub), so the explicit add below is the only place it survives.
	if (Array.isArray(selection)) {
		const names = selection.map(String).filter((name) => !CHILD_REMOVED_EXTENSIONS.includes(name) && name !== BUDGET_EXTENSION);
		return [...names.map(stub), stub(BUDGET_EXTENSION)];
	}
	const obj = (selection ?? {}) as { add?: unknown; remove?: unknown };
	const addNames = (Array.isArray(obj.add) ? obj.add.map(String) : []).filter((name) => name !== BUDGET_EXTENSION);
	const removeNames = [...(Array.isArray(obj.remove) ? obj.remove.map(String).filter((name) => name !== BUDGET_EXTENSION) : []), ...CHILD_REMOVED_EXTENSIONS];
	return { add: [...addNames.map(stub), stub(BUDGET_EXTENSION)], remove: [...new Set(removeNames)].map(stub) };
}

function assistantText(model: unknown): string {
	const msgs = Array.isArray(model) ? model : [];
	for (const m of [...msgs].reverse()) {
		const content = (m as { content?: unknown })?.content;
		if (!Array.isArray(content)) continue;
		const text = content
			.filter((p) => (p as { type?: string })?.type === "text")
			.map((p) => (p as { text?: string }).text ?? "")
			.join("");
		if (text) return text;
	}
	return "";
}

/** The text with a trailing lone-DONE line removed (the lenient endsWithDone shape), or unchanged. */
function withoutTrailingDone(text: string): string {
	if (!endsWithDone(text)) return text;
	const lines = text.split("\n");
	for (let i = lines.length - 1; i >= 0; i--) {
		if (lines[i].trim()) return lines.slice(0, i).join("\n");
	}
	return text;
}

/**
 * The answer a settled child returns to its parent, from its transcript entries newest-first
 * (the scanEntries descending order both call sites use). Normally the newest assistant text.
 * A newest message that is only a DONE marker (bare DONE, possibly dressed up) carries no
 * report — it is a continuation's closing line — so fall back to the newest earlier substantive
 * assistant text, preferring one that did not accompany a tool call (a final report over
 * mid-work narration). Returns "" when no substantive assistant text exists, so callers show
 * their existing empty-answer text instead of a bare DONE.
 */
export function childAnswerText(entries: Iterable<unknown>): string {
	const found: { text: string; toolCall: boolean }[] = [];
	for (const e of entries) {
		const m = (e as { model?: unknown })?.model;
		if (!Array.isArray(m) || (m[0] as { role?: string })?.role !== "assistant") continue;
		const text = assistantText(m);
		if (!text) continue;
		const toolCall = m.some((msg) => {
			const content = (msg as { content?: unknown })?.content;
			return Array.isArray(content) && content.some((p) => (p as { type?: string })?.type === "toolCall" || (p as { type?: string })?.type === "tool_use");
		});
		found.push({ text, toolCall });
	}
	const substantive = (text: string) => withoutTrailingDone(text).trim().length > 0;
	if (found[0] && substantive(found[0].text)) return found[0].text;
	return found.find((f) => !f.toolCall && substantive(f.text))?.text ?? found.find((f) => substantive(f.text))?.text ?? "";
}

function textResult(text: string, isError: boolean, structuredOutput: { [key: string]: JsonValue }, details?: { [key: string]: JsonValue }) {
	return { output: [{ type: "text" as const, text }], isError, structuredOutput, ...(details ? { details } : {}) };
}

/** Cap an answer for inline return, naming the child chat that holds the full text. */
export function capAnswer(answer: string, childId: number | string): string {
	return answer.length > DELEGATE_MAX_ANSWER_CHARS
		? `${answer.slice(0, DELEGATE_MAX_ANSWER_CHARS)}\n…[truncated ${answer.length - DELEGATE_MAX_ANSWER_CHARS} chars; full answer is in child chat ${childId}]`
		: answer;
}

/** One background run, as stored in its anchor task's input and terminal outcome. */
export interface DelegateRunResult {
	runId: string;
	agent: string;
	/** done | timeout | cancelled | the child's settled status (aborted, ...). */
	status: string;
	conversationId?: number | string;
	answer?: string;
	reason?: string;
}

type DelegateAnchorInput = { runId: string; agent: string; task: string; deadline: number };
type DelegateAnchorState = { phase: "start" } | { phase: "wait"; childId: number | string; cancelled: boolean };
type DelegateReporterInput = DelegateRunResult;

/** The report text a reporter posts into the parent chat when a background run ends. */
export function delegateReportText(result: DelegateRunResult): string {
	const child = result.conversationId !== undefined ? `, child chat ${result.conversationId}` : "";
	// DELEGATE-FOLD D3: childAnswerText can return "" (or whitespace-only), which is not nullish, so the empty fallback must test trimmed content, not just absence.
	if (result.status === "done") return `[Background subagent ${result.agent} finished] Run ${result.runId}${child}.\n\n${result.answer?.trim() ? result.answer : "(it returned an empty answer)"}`;
	return `[Background subagent ${result.agent} ${result.status}] Run ${result.runId}${child}.${result.reason ? ` ${result.reason}` : ""}`;
}

/** Foreground done text (FG-TRIM): the capped child answer verbatim, or the empty fallback when it has no non-whitespace content — the same D3 semantics as delegateReportText/delegateWaitText. */
export function foregroundDelegateText(cappedAnswer: string, role: string): string {
	return cappedAnswer.trim() ? cappedAnswer : `(delegate ${role} returned an empty answer)`;
}

/** The text delegate_wait returns for a finished run. */
export function delegateWaitText(result: DelegateRunResult): string {
	if (result.status === "done") return result.answer?.trim() ? result.answer : `(delegate ${result.agent} returned an empty answer)`;
	const child = result.conversationId !== undefined ? ` Its transcript is child chat ${result.conversationId}.` : "";
	return `Background delegate ${result.agent} (run ${result.runId}) ended with status ${result.status}${result.reason ? `: ${result.reason}` : ""}.${child}`;
}

type DelegateApiLike = {
	conversationId: ConversationId;
	commit<T>(change: (tx: Tx) => T | Promise<T>, context: Context): Promise<T>;
};

/** A run's finished result from its anchor record, once the anchor is terminal or completing. */
function anchorOutcome(record: TaskRecord<JsonValue, JsonValue, JsonValue>): DelegateRunResult | undefined {
	const state = record.state;
	if (state.status !== "terminal" && state.status !== "completing") return undefined;
	const input = record.input as unknown as DelegateAnchorInput;
	if (state.outcome.status === "completed") return state.outcome.result as unknown as DelegateRunResult;
	return { runId: input.runId, agent: input.agent, status: state.outcome.status };
}

/** Find a background run's anchor task in this conversation by runId or child conversation id. */
export type DelegateCancelOutcome =
	| { outcome: "cancelling"; runId: string; agent: string }
	| { outcome: "finished"; runId: string; agent: string; status: string; result: DelegateRunResult }
	| { outcome: "not_found"; runId?: string };

/**
 * DELEGATE-FOLD D2: find a finished run's durable receipt entry in `apiLike`'s conversation by
 * runId or child conversation id. Consulted only when the anchor lookup misses (a receipt always
 * means finished, so wait/cancel never fabricate a running record from one). Fail-open undefined:
 * a broken scan reads as no receipt, preserving today's not_found behaviour (hasParkedReporter shape).
 */
export async function findDelegateReceipt(apiLike: DelegateApiLike, context: Context, refs: { runId?: string; conversationId?: string | number }): Promise<DelegateRunResult | undefined> {
	if (refs.runId === undefined && refs.conversationId === undefined) return undefined;
	try {
		return await apiLike.commit(async (tx) => {
			let cursor: Cursor | undefined;
			let scanned = 0;
			while (scanned < 10_000) {
				const page = await tx.scanEntries({ conversationId: apiLike.conversationId, order: "descending" }, 100, cursor);
				const hit = page.items.find((entry) => {
					if (entry.kind !== DELEGATE_RESULT_ENTRY_KIND) return false;
					const data = entry.data as Partial<DelegateRunResult> | undefined;
					if (!data || typeof data.runId !== "string" || typeof data.agent !== "string" || typeof data.status !== "string") return false;
					// A corrupt/future payload must not reach the text builders (answer?.trim() would throw on a non-string).
					if (data.answer !== undefined && typeof data.answer !== "string") return false;
					if (data.reason !== undefined && typeof data.reason !== "string") return false;
					if (data.conversationId !== undefined && typeof data.conversationId !== "string" && typeof data.conversationId !== "number") return false;
					return (refs.runId !== undefined && data.runId === refs.runId) || (refs.conversationId !== undefined && data.conversationId !== undefined && String(data.conversationId) === String(refs.conversationId));
				});
				if (hit) return hit.data as unknown as DelegateRunResult;
				scanned += page.items.length;
				if (!page.next || page.items.length === 0) break;
				cursor = page.next;
			}
			return undefined;
		}, context);
	} catch {
		return undefined;
	}
}

/**
 * Request cancellation of a background run by runId or child conversation id: find its anchor in
 * `apiLike`'s conversation and signal it (the anchor aborts the child and reports cancelled).
 * Shared by the `delegate_cancel` model tool and the server's delegate-cancel handler fallback.
 * A run whose anchor scan misses but whose durable receipt exists is already finished (D2).
 */
export async function requestDelegateCancel(apiLike: DelegateApiLike, context: Context, refs: { runId?: string; conversationId?: string | number }): Promise<DelegateCancelOutcome> {
	const record = await findAnchor(apiLike, context, refs.runId, refs.conversationId !== undefined ? String(refs.conversationId) : undefined);
	if (!record) {
		const receipt = await findDelegateReceipt(apiLike, context, refs);
		if (receipt) return { outcome: "finished", runId: receipt.runId, agent: receipt.agent, status: receipt.status, result: receipt };
		return { outcome: "not_found", ...(refs.runId !== undefined ? { runId: refs.runId } : {}) };
	}
	const input = record.input as unknown as DelegateAnchorInput;
	const result = anchorOutcome(record);
	if (result) return { outcome: "finished", runId: result.runId, agent: result.agent, status: result.status, result };
	await apiLike.commit(async (tx) => {
		await tx.signal(record.id, DelegateCancelledSignal, input.runId, { runId: input.runId });
	}, context);
	return { outcome: "cancelling", runId: input.runId, agent: input.agent };
}

/**
 * True while a background delegate's reporter is parked (sleeping) in its report phase for
 * `apiLike`'s conversation — the idle-arrival hold behind an explicit Stop (bug E follow-up):
 * the report has no queued inbox item yet, so deliver-now and the view's held card both key
 * off this scan. Fail-open false: any scan error reads as not parked (the reporter's own
 * ≤1s poll still releases it once the marker clears).
 */
export async function hasParkedReporter(apiLike: DelegateApiLike, context: Context): Promise<boolean> {
	try {
		return await apiLike.commit(async (tx) => {
			let cursor: Cursor | undefined;
			let scanned = 0;
			while (scanned < 10_000) {
				const page = await tx.scanTasks({ kind: DELEGATE_REPORTER_TASK, conversationId: apiLike.conversationId, order: "descending" }, 100, cursor);
				const hit = page.items.some((record) => {
					const state = record.state as { status?: unknown; checkpoint?: { phase?: unknown } };
					return state.status === "sleeping" && state.checkpoint?.phase === "report";
				});
				if (hit) return true;
				scanned += page.items.length;
				if (!page.next || page.items.length === 0) break;
				cursor = page.next;
			}
			return false;
		}, context);
	} catch {
		return false;
	}
}

async function findAnchor(api: DelegateApiLike, context: Context, runId: string | undefined, childRef: string | undefined): Promise<TaskRecord<JsonValue, JsonValue, JsonValue> | undefined> {
	const matches = (record: TaskRecord<JsonValue, JsonValue, JsonValue>) => {
		const input = record.input as unknown as DelegateAnchorInput;
		if (runId !== undefined && input.runId === runId) return true;
		if (childRef === undefined) return false;
		const outcome = anchorOutcome(record);
		if (outcome?.conversationId !== undefined && String(outcome.conversationId) === childRef) return true;
		const checkpoint = "checkpoint" in record.state ? (record.state.checkpoint as Partial<DelegateAnchorState>) : undefined;
		return checkpoint?.phase === "wait" && String(checkpoint.childId) === childRef;
	};
	// Page past the first 100 newest anchors: a busy conversation can hold more background
	// runs than one page, and wait/cancel must still find an older run (bounded at 10,000
	// scanned records so a pathological registry cannot loop forever).
	return api.commit(async (tx) => {
		let cursor: Cursor | undefined;
		let scanned = 0;
		while (scanned < 10_000) {
			const page = await tx.scanTasks({ kind: DELEGATE_ANCHOR_TASK, conversationId: api.conversationId, order: "descending" }, 100, cursor);
			const hit = page.items.find(matches);
			if (hit) return hit;
			scanned += page.items.length;
			if (!page.next || page.items.length === 0) break;
			cursor = page.next;
		}
		return undefined;
	}, context);
}

/**
 * The Phase 2 bundle: the foreground/background `delegate` tool, `delegate_wait`, `delegate_cancel`,
 * and the anchor+reporter tasks behind background runs — all sharing one limiter and the child-folder
 * callback, so every spawn path (foreground park, background anchor) draws from the same global cap.
 */
export function createDelegateTools(options: DelegateToolOptions = {}) {
	const timeoutMs = options.timeoutMs ?? DELEGATE_DEFAULT_TIMEOUT_MS;
	const limiter = new DelegateLimiter(() => (typeof options.maxSubagents === "function" ? options.maxSubagents() : options.maxSubagents ?? 4));
	const maxNow = () => normalizeMaxSubagents(typeof options.maxSubagents === "function" ? options.maxSubagents() : options.maxSubagents ?? 4);

	async function abortChild(api: { conversation: (id: never, ctx: never) => Promise<{ abort: (ctx: never) => Promise<unknown> } | undefined> }, childId: number | string, context: never) {
		try {
			const child = await api.conversation(childId as never, context);
			await child?.abort(context);
		} catch {
			// Best effort: a child conversation that cannot be reached is abandoned, not fatal.
		}
	}

	const bgKey = (parentId: number | string, runId: string) => `bg:${parentId}:${runId}`;

	async function abortChildConversation(runtime: TaskRuntime<DelegateAnchorInput, DelegateAnchorState, DelegateRunResult, object>, childId: number | string, context: Context) {
		try {
			const child = await runtime.conversation(childId as never, context);
			await child?.abort(context);
		} catch {
			// Best effort, as in the foreground timeout: a stuck child must not block the anchor.
		}
	}

	// The reporter: posts a finished background run's capped answer back into the parent chat as a
	// steer, in the same commit that ends it (requestId-deduped, so a restart cannot send twice).
	// Steer, not follow-up: a busy parent receives the report after its current tool step instead of
	// only when the run answers, and `onAbort: "keep"` so a parent Stop while the report is queued
	// cannot withdraw it — background anchors survive ordinary Stop, and their reports must too
	// (the server drains a stranded report with a continue; see src/agent/steer.ts). When the parent is
	// idle the steer places at once and starts a new run, exactly as a follow-up would.
	const reporterTask = defineTask<DelegateReporterInput, { phase: "report" }, { reported: boolean }, object>({
		name: DELEGATE_REPORTER_TASK,
		version: 1,
		initial: () => ({ phase: "report" }),
		phases: {
			report: async (task, runtime, context) => {
				// Bug E follow-up: never admit into an explicitly stopped parent (Stop). The marker is
				// re-read inside the commit callback too, so a Stop landing between this check and the
				// commit still parks instead of admitting; the sleep-park wakes on the next poll, where
				// Deliver now (or the getter clearing) lets the same report through exactly once.
				const stoppedHere = (): boolean => {
					try {
						return options.isStopped?.(runtime.conversationId) ?? false;
					} catch {
						return false;
					}
				};
				const park = () => ({ status: "sleeping" as const, until: Date.now() + DELEGATE_WAIT_POLL_MS, checkpoint: { phase: "report" as const } });
				if (stoppedHere()) {
					await runtime.commit(() => park(), context);
					return;
				}
				const handle = (await runtime.conversation(runtime.conversationId, context))!;
				await runtime.commit(async (tx) => {
					if (stoppedHere()) return park();
					await handle.admit(tx, {
						type: "input",
						content: delegateReportText(task.input),
						whenBusy: "steer",
						onAbort: "keep",
						requestId: `delegate-report:${task.input.runId}`,
						// Entry data rides pi.inbox onto the committed pi.user entry (the WA-FIX steer
						// precedent), so the browser can tell a delivered delegate report from a user
						// message and render it as a closed subagent row, never a full user box.
						entry: {
							kind: "pi.user",
							data: {
								whenBusy: "steer",
								delegateReport: {
									agent: task.input.agent,
									status: task.input.status,
									runId: task.input.runId,
									...(task.input.conversationId !== undefined ? { conversationId: task.input.conversationId } : {}),
								},
							},
						},
					});
					return { status: "terminal" as const, outcome: { status: "completed" as const, result: { reported: true } } };
				}, context);
			},
		},
		abort: async (_task, runtime, context) => {
			await runtime.commit(() => ({ status: "terminal" as const, outcome: { status: "aborted" as const, reason: "delegate reporter aborted" } }), context).catch(() => {});
		},
	});

	/** End an anchor run: free its limiter slot, hand the result to a reporter, and go terminal with it. */
	async function finishAnchor(runtime: TaskRuntime<DelegateAnchorInput, DelegateAnchorState, DelegateRunResult, object>, context: Context, result: DelegateRunResult) {
		limiter.release(bgKey(runtime.conversationId, result.runId));
		await runtime.commit(async (tx) => {
			// DELEGATE-FOLD D1: the durable receipt rides the same commit as the reporter task, so a
			// finished run stays findable even if the reporter's steer is later folded away or the
			// anchor scan misses. Data-only entry (no model field): invisible in model context.
			await tx.appendEntry(runtime.conversationId, { kind: DELEGATE_RESULT_ENTRY_KIND, data: result as unknown as JsonValue });
			await tx.createTask(reporterTask, { ...result }, { ownership: { kind: "conversation" }, conversationId: runtime.conversationId, background: true });
			return { status: "terminal" as const, outcome: { status: "completed" as const, result } };
		}, context);
	}

	// The anchor: a conversation-owned background task in the parent chat that owns the child
	// conversation, so the child survives the parent's ordinary Stop and idle waits (example-22
	// pattern). It sleeps on the child's settlement, a cancel signal, or the deadline, then reports.
	const anchorTask = defineTask<DelegateAnchorInput, DelegateAnchorState, DelegateRunResult, object>({
		name: DELEGATE_ANCHOR_TASK,
		version: 1,
		initial: () => ({ phase: "start" }),
		phases: {
			start: async (task, runtime, context) => {
				const input = task.input;
				// A cancel that arrived before this phase ran (early signal) ends the run with no child.
				const cancelledEarly = await runtime.readSignal(DelegateCancelledSignal, input.runId, context);
				if (cancelledEarly?.kind === "value") {
					await finishAnchor(runtime, context, { runId: input.runId, agent: input.agent, status: "cancelled", reason: "Cancelled before the subagent started." });
					return;
				}
				if (runtime.now() >= input.deadline) {
					await finishAnchor(runtime, context, { runId: input.runId, agent: input.agent, status: "timeout", reason: "Timed out before the subagent started." });
					return;
				}
				const spec = delegateRoleSpec(input.agent);
				if (!spec) {
					await finishAnchor(runtime, context, { runId: input.runId, agent: input.agent, status: "invalid", reason: `Unknown delegate role "${input.agent}".` });
					return;
				}
				// runtime.commit's callback returns the NEXT TASK STATE (or undefined to leave it unchanged) —
				// capture read results outside instead of returning them, or the stored state loses its status.
				let childId!: number | string;
				await runtime.commit(async (tx) => {
					const existing = (await tx.scanConversations({ ownerTaskId: runtime.taskId }, 1)).items[0];
					if (existing !== undefined) { childId = existing.id as number | string; return undefined; }
					const created = await tx.createConversation({ ownership: { kind: "task", taskId: runtime.taskId } });
					const copied = (await tx.doc(AgentDoc, created.id)).extensions;
					await configure(tx, created.id, { extensions: selectionForChild(copied), instructions: spec.prompt, maxTurns: spec.maxTurns });
					childId = created.id as number | string;
					return undefined;
				}, context);
				options.onChildCreated?.(String(childId), String(runtime.conversationId), input.agent);
				if (!options.budgetFor?.(String(childId))) options.onChildBudget?.(String(childId), { parentId: String(runtime.conversationId), agent: input.agent, startedAt: input.deadline - timeoutMs, deadline: input.deadline, maxTurns: spec.maxTurns, continuations: 0 });
				const request = { type: "input", content: input.task, requestId: `delegate-bg:${input.runId}`, notify: { taskId: runtime.taskId, key: SETTLED_KEY } } as const;
				await (await runtime.conversation(childId as never, context))!.submit(request, context);
				await runtime.commit(() => ({ status: "sleeping" as const, signals: [SubmissionSettled.key(SETTLED_KEY), DelegateCancelledSignal.key(input.runId)], until: input.deadline, checkpoint: { phase: "wait" as const, childId, cancelled: false } }), context);
			},
			wait: async (task, runtime, context) => {
				const input = task.input;
				const childId = task.state.checkpoint.childId;
				const settled = await runtime.readSignal(SubmissionSettled, SETTLED_KEY, context);
				const cancelledNow = task.state.checkpoint.cancelled ? undefined : await runtime.readSignal(DelegateCancelledSignal, input.runId, context);
				const cancelled = task.state.checkpoint.cancelled || cancelledNow?.kind === "value";
				if (settled?.kind !== "value") {
					if (cancelled && !task.state.checkpoint.cancelled) {
						// Cancel woke us: abort the child (fire-and-forget, as the foreground timeout does)
						// and sleep again on the settlement, flagged cancelled, until the deadline.
						void abortChildConversation(runtime, childId, context);
						await runtime.commit(() => ({ status: "sleeping" as const, signals: [SubmissionSettled.key(SETTLED_KEY)], until: input.deadline, checkpoint: { phase: "wait" as const, childId, cancelled: true } }), context);
						return;
					}
					// Deadline expiry (or a cancel whose child never settled by the deadline).
					void abortChildConversation(runtime, childId, context);
					await finishAnchor(runtime, context, cancelled
						? { runId: input.runId, agent: input.agent, status: "cancelled", conversationId: childId, reason: "Cancelled; the subagent did not settle before the deadline." }
						: { runId: input.runId, agent: input.agent, status: "timeout", conversationId: childId, reason: `Timed out after ${Math.round(timeoutMs / 1000)}s and was aborted.` });
					return;
				}
				const settledRecord = settled.value as { status: string; reason?: string };
				if (cancelled) {
					await finishAnchor(runtime, context, { runId: input.runId, agent: input.agent, status: "cancelled", conversationId: childId, reason: settledRecord.reason ? `Cancelled (${settledRecord.reason}).` : "Cancelled." });
					return;
				}
				if (settledRecord.status !== "done") {
					await finishAnchor(runtime, context, { runId: input.runId, agent: input.agent, status: settledRecord.status, conversationId: childId, reason: settledRecord.reason });
					return;
				}
				let answer = "";
				await runtime.commit(async (tx) => {
					const page = await tx.scanEntries({ conversationId: childId as never, order: "descending" }, 40);
					answer = childAnswerText(page.items);
					return undefined;
				}, context);
				await finishAnchor(runtime, context, { runId: input.runId, agent: input.agent, status: "done", conversationId: childId, answer: capAnswer(answer, childId) });
			},
		},
		abort: async (task, runtime, context) => {
			const input = task.input;
			const childId = task.state.checkpoint.phase === "wait" ? task.state.checkpoint.childId : undefined;
			const result: DelegateRunResult = { runId: input.runId, agent: input.agent, status: "cancelled", ...(childId !== undefined ? { conversationId: childId } : {}), reason: "Background delegate anchor aborted." };
			try {
				await finishAnchor(runtime, context, result);
			} catch {
				limiter.release(bgKey(runtime.conversationId, input.runId));
				// Best-effort receipt (D1): the fallback commit appends it too, but a failed append
				// must not lose the terminal outcome, so the append is swallowed inside the commit.
				await runtime.commit(async (tx) => {
					try { await tx.appendEntry(runtime.conversationId, { kind: DELEGATE_RESULT_ENTRY_KIND, data: result as unknown as JsonValue }); } catch { /* receipt is best-effort here */ }
					return { status: "terminal" as const, outcome: { status: "completed" as const, result } };
				}, context).catch(() => {});
			}
		},
	});

	const delegateTool = defineTool({
		name: DELEGATE_TOOL_NAME,
		// Order matters (DG2): benefit first, roles, behaviour, the parallel rule (with its cost
		// phrase) in the middle, and the self-contained-task rule last — the cost warning must not
		// be the final thing the model reads.
		description:
			"Hand a self-contained task to a subagent: a fresh child conversation with its own clean context. Use it to keep long investigation, review or planning out of this chat, and to run independent work at the same time.\n\n" +
			`Roles (agent):\n${DELEGATE_ROLES.map((role) => `- ${role}: ${DELEGATE_ROLE_SPECS[role].summary}`).join("\n")}\n\n` +
			`This chat waits for the answer, up to ${Math.round(timeoutMs / 60000)} minutes. The answer comes back inline (capped at ${DELEGATE_MAX_ANSWER_CHARS.toLocaleString("en-US")} characters); the full transcript stays in the subagent's own chat. The subagent works in the same workspace folder and inherits this chat's tools and permissions exactly, except it cannot create subagents of its own.\n\n` +
			"When several delegate tasks are independent of each other, issue the delegate calls in the same block so they run in parallel and you receive the answers together. Each call is a full extra model run, so only parallelize tasks that do not depend on each other's results.\n\n" +
			"Background option: pass background:true to start the subagent without waiting. The call returns straight away with a run id, the subagent keeps running while you work, and its answer is posted back into this chat when it finishes — as a steer, so it joins after your current step if you are busy, or starts a new run if you are idle. Use delegate_wait(runId) to block for one run's answer, and delegate_cancel(runId) to stop one. If you wait for a run, the posted report repeats the same answer — account for it once.\n\n" +
			"The subagent cannot see this conversation, so put everything it needs in task: the goal, the file paths, the constraints and what to report back.",
		// DG3: agent is an enum of the roles. Checked against the installed pi-ai validator:
		// an out-of-enum value fails with `agent: expected one of [...]`, a clear error result
		// naming every valid role — so the execute-time Unknown-role check below is only a
		// fallback for callers that bypass schema validation.
		parameters: obj({
			agent: oneOf(DELEGATE_ROLES, {
				description: "Which subagent role to use. See the role list in the tool description.",
			}),
			task: str({
				minLength: 1,
				description: "The self-contained brief: goal, file paths, constraints and what to return. The subagent sees nothing else.",
			}),
			background: opt(bool({
				description: "Start in the background and return immediately with a run id; the answer is posted back into this chat when the subagent finishes (or use delegate_wait). Omit for the usual foreground call that waits for the answer.",
			})),
		}),
		// Phase 2 codemode: parked tools are model-only, so scripts cannot reach them.
		callers: ["model"],
		replay: "safe",
		async execute(args, api, context) {
			const fgKey = foregroundCancelKey(api.taskId);
			const spec = delegateRoleSpec(args.agent);
			if (!spec)
				return textResult(
					`Unknown delegate role "${args.agent}". Valid roles: ${DELEGATE_ROLES.join(", ")}.`,
					true,
					{ agent: args.agent, status: "invalid" },
				);
			const parked = api.checkpoint as ParkCheckpoint | undefined;
			if (parked) {
				const done = await api.readSignal(SubmissionSettled, SETTLED_KEY, context);
				if (done?.kind === "value") {
					const settled = done.value as { status: string; reason?: string };
					const childId = parked.childId;
					if (settled.status !== "done") {
						limiter.release(fgKey);
						return textResult(
							`Delegate ${spec.role} did not answer (status ${settled.status}${settled.reason ? `: ${settled.reason}` : ""}). Its transcript is child chat ${childId}.`,
							true,
							{ agent: spec.role, status: settled.status, conversationId: childId },
							{ agent: spec.role, status: settled.status, conversationId: childId },
						);
					}
					const answer = await api.commit(async (tx) => {
						const page = await tx.scanEntries({ conversationId: childId as never, order: "descending" }, 40);
						return childAnswerText(page.items);
					}, context);
					const capped = capAnswer(answer, childId);
					limiter.release(fgKey);
					return textResult(foregroundDelegateText(capped, spec.role), false, {
						agent: spec.role,
						status: "done",
						conversationId: childId,
						answerChars: answer.length,
					}, { agent: spec.role, status: "done", conversationId: childId });
				}
				const cancelled = await api.readSignal(DelegateCancelledSignal, foregroundCancelKey(api.taskId), context);
				if (cancelled?.kind === "value") {
					void abortChild(api as never, parked.childId, context as never);
					limiter.release(fgKey);
					return textResult(
						`Delegate ${spec.role} was cancelled. Its partial transcript is child chat ${parked.childId}.`,
						true,
						{ agent: spec.role, status: "cancelled", conversationId: parked.childId },
						{ agent: spec.role, status: "cancelled", conversationId: parked.childId },
					);
				}
				if (api.now() >= parked.deadline) {
					// Fire-and-forget: aborting waits for the child run to settle, and a child stuck in a
					// model request that ignores abort would otherwise block the timeout result forever.
					void abortChild(api as never, parked.childId, context as never);
					limiter.release(fgKey);
					return textResult(
						`Delegate ${spec.role} timed out after ${Math.round(timeoutMs / 1000)}s and was aborted. Its partial transcript is child chat ${parked.childId}.`,
						true,
						{ agent: spec.role, status: "timeout", conversationId: parked.childId },
						{ agent: spec.role, status: "timeout", conversationId: parked.childId },
					);
				}
				// Woken without a settlement before the deadline (should not happen): park again.
				return { kind: "sleep" as const, signals: [SubmissionSettled.key(SETTLED_KEY), DelegateCancelledSignal.key(foregroundCancelKey(api.taskId))], until: parked.deadline, checkpoint: parked };
			}

			if (args.background) {
				const runId = `run-${api.callId}`;
				const key = bgKey(api.conversationId, runId);
				if (!limiter.tryAcquire(key)) {
					return textResult(delegateLimitText(maxNow(), limiter.size), true, { agent: spec.role, status: "limit", limit: maxNow(), running: limiter.size, background: true, runId });
				}
				try {
					const anchorId = await api.createTask(anchorTask, { runId, agent: spec.role, task: args.task, deadline: api.now() + timeoutMs }, { ownership: { kind: "conversation" }, background: true, key: "anchor" }, context);
					const details = { agent: spec.role, status: "running", background: true, runId, anchorTaskId: Number(anchorId), task: capDetailTask(args.task) };
					await api.details(details, context);
					return textResult(
						`Background delegate ${spec.role} started (run ${runId}). It keeps running while you work; its answer will be posted back into this chat when it finishes (joining after your current step if you are busy, or starting a new run if you are idle). Use delegate_wait with runId "${runId}" to block for the answer instead, or delegate_cancel with that runId to stop it.`,
						false,
						{ agent: spec.role, status: "running", background: true, runId, anchorTaskId: Number(anchorId) },
						details,
					);
				} catch (error) {
					limiter.release(key);
					throw error;
				}
			}
			if (!limiter.tryAcquire(fgKey)) {
				return textResult(delegateLimitText(maxNow(), limiter.size), true, { agent: spec.role, status: "limit", limit: maxNow(), running: limiter.size });
			}
			const parentId = String(api.conversationId);
			let childId: number | string;
			try {
			childId = await api.commit(async (tx) => {
				const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
				if (existing !== undefined) return existing.id;
				const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
				// The child already copied this conversation's agent (Pi Durable task-owned creation), so
				// its permissions are the parent's. Remove `delegate` (no subagent inception) and
				// `keep-going` (see selectionForChild) — merged into the copied selection, since
				// configure() replaces it as a whole.
				const copied = (await tx.doc(AgentDoc, created.id)).extensions;
				await configure(tx, created.id, {
					extensions: selectionForChild(copied),
					instructions: spec.prompt,
					maxTurns: spec.maxTurns,
				});
				return created.id;
			}, context);
			} catch (error) {
				limiter.release(fgKey);
				throw error;
			}
			options.onChildCreated?.(String(childId), parentId, spec.role);
			const startedAt = api.now();
			const deadline = startedAt + timeoutMs;
			// Replay guard: a rerun that finds the existing child must not reset its budget record.
			if (!options.budgetFor?.(String(childId))) options.onChildBudget?.(String(childId), { parentId, agent: spec.role, startedAt, deadline, maxTurns: spec.maxTurns, continuations: 0 });
			// UI visibility: the spawn-time details ride the live tool slot while the child runs (the server
			// turns sleeping slots into the running-subagents strip) and become the result details when the
			// result omits its own; the result paths above set explicit details anyway. Task text is capped:
			// details are stored, and the full task already lives in the call arguments.
			await api.details({ conversationId: childId, agent: spec.role, task: capDetailTask(args.task) }, context);
			const request = {
				type: "input",
				content: args.task,
				requestId: `delegate:${api.taskId}`,
				notify: { taskId: api.taskId, key: SETTLED_KEY },
			} as const;
			await (await api.conversation(childId as never, context))!.submit(request, context);
			const checkpoint: ParkCheckpoint = { childId, deadline };
			return { kind: "sleep" as const, signals: [SubmissionSettled.key(SETTLED_KEY), DelegateCancelledSignal.key(foregroundCancelKey(api.taskId))], until: deadline, checkpoint };
		},
		async cancel(_args, api, context) {
			const parked = api.checkpoint as ParkCheckpoint | undefined;
			limiter.release(foregroundCancelKey(api.taskId));
			if (parked) await abortChild(api as never, parked.childId, context as never);
		},
	});

	const continueTool = defineTool({
		name: DELEGATE_CONTINUE_TOOL_NAME,
		description: "Continue a finished subagent in its SAME child chat (keeps its cached context and transcript) with a fresh budget chunk (+25 rounds / +5 minutes, at most 2 continuations per child). Use when a delegate returned an interim report ending in NEEDS-MORE:, or timed out / hit its round limit with work left. Parks until the child answers or the chunk deadline passes. The child keeps its role instructions and tools unchanged; only its round/time budget is reset.",
		parameters: obj({
			conversationId: str({ minLength: 1, description: "The child chat id from the delegate result details (conversationId)." }),
			task: str({ minLength: 1, description: "The continuation brief: what remains, given the child's interim report (the child still has its full transcript)." }),
		}),
		callers: ["model"],
		replay: "safe",
		async execute(args, api, context) {
			const fgKey = foregroundCancelKey(api.taskId);
			const parked = api.checkpoint as ParkCheckpoint | undefined;
			if (parked) {
				const role = parked.agent ?? "subagent";
				const done = await api.readSignal(SubmissionSettled, SETTLED_KEY, context);
				if (done?.kind === "value") {
					const settled = done.value as { status: string; reason?: string };
					const childId = parked.childId;
					if (settled.status !== "done") {
						limiter.release(fgKey);
						return textResult(
							`Delegate ${role} continuation did not answer (status ${settled.status}${settled.reason ? `: ${settled.reason}` : ""}). Its transcript is child chat ${childId}.`,
							true,
							{ agent: role, status: settled.status, conversationId: childId, continuation: true },
							{ agent: role, status: settled.status, conversationId: childId },
						);
					}
					const answer = await api.commit(async (tx) => {
						const page = await tx.scanEntries({ conversationId: childId as never, order: "descending" }, 40);
						return childAnswerText(page.items);
					}, context);
					const capped = capAnswer(answer, childId);
					limiter.release(fgKey);
					return textResult(foregroundDelegateText(capped, role), false, {
						agent: role,
						status: "done",
						conversationId: childId,
						continuation: true,
						answerChars: answer.length,
					}, { agent: role, status: "done", conversationId: childId });
				}
				const cancelled = await api.readSignal(DelegateCancelledSignal, foregroundCancelKey(api.taskId), context);
				if (cancelled?.kind === "value") {
					void abortChild(api as never, parked.childId, context as never);
					limiter.release(fgKey);
					return textResult(
						`Delegate ${role} continuation was cancelled. Its partial transcript is child chat ${parked.childId}.`,
						true,
						{ agent: role, status: "cancelled", conversationId: parked.childId, continuation: true },
						{ agent: role, status: "cancelled", conversationId: parked.childId },
					);
				}
				if (api.now() >= parked.deadline) {
					void abortChild(api as never, parked.childId, context as never);
					limiter.release(fgKey);
					return textResult(
						`Delegate ${role} continuation timed out after ${Math.round(CONTINUE_TIMEOUT_MS / 1000)}s and was aborted. Its partial transcript is child chat ${parked.childId}.`,
						true,
						{ agent: role, status: "timeout", conversationId: parked.childId, continuation: true },
						{ agent: role, status: "timeout", conversationId: parked.childId },
					);
				}
				return { kind: "sleep" as const, signals: [SubmissionSettled.key(SETTLED_KEY), DelegateCancelledSignal.key(foregroundCancelKey(api.taskId))], until: parked.deadline, checkpoint: parked };
			}
			const childRef = args.conversationId;
			// Storage conversation ids are numeric; the model passes the string form from result details.
			const childId = /^\d+$/.test(childRef) ? Number(childRef) : childRef;
			const record = options.budgetFor?.(String(childRef));
			if (!record)
				return textResult(
					`No delegate budget record for child chat ${childRef}. delegate_continue only continues subagents spawned by delegate in this app (their budget is recorded at spawn); start a fresh delegate for anything else.`,
					true,
					{ status: "no_budget_record", conversationId: childRef, continuation: true },
				);
			if (record.continuations >= CHILD_MAX_CONTINUATIONS)
				return textResult(
					`Child chat ${childRef} has already used its ${CHILD_MAX_CONTINUATIONS} continuations. Work with its last report, or start a fresh delegate with a narrower brief.`,
					true,
					{ agent: record.agent, status: "budget_capped", conversationId: childRef, continuation: true, continuations: record.continuations },
				);
			if (record.parentId !== String(api.conversationId))
				return textResult(
					`Child chat ${childRef} belongs to another chat (its budget record parent is ${record.parentId}). delegate_continue only continues this chat's own subagents.`,
					true,
					{ agent: record.agent, status: "wrong_parent", conversationId: childRef, continuation: true },
				);
			// Settled check: LiveDoc.run is present exactly while the child is busy. Continuing a running
			// child would queue behind its current run while configure(maxTurns) truncates that run mid-flight.
			const childRunning = await api.commit(async (tx) => {
				const live = await tx.doc(LiveDoc, childId as never);
				return live?.run !== undefined;
			}, context);
			if (childRunning)
				return textResult(
					`Child chat ${childRef} is still running. Wait for it to settle (delegate_wait for a background run, or its transcript), then continue it.`,
					true,
					{ agent: record.agent, status: "child_running", conversationId: childRef, continuation: true },
				);
			if (!limiter.tryAcquire(fgKey)) {
				return textResult(delegateLimitText(maxNow(), limiter.size), true, { agent: record.agent, status: "limit", limit: maxNow(), running: limiter.size, conversationId: childRef, continuation: true });
			}
			const startedAt = api.now();
			const deadline = startedAt + CONTINUE_TIMEOUT_MS;
			try {
				await api.commit(async (tx) => {
					// Partial configure: maxTurns only — instructions/extensions stay byte-identical, so the child's prompt cache survives.
					await configure(tx, childId as never, { maxTurns: CONTINUE_MAX_TURNS });
				}, context);
				await api.details({ conversationId: childId, agent: record.agent, task: capDetailTask(args.task) }, context);
				const request = {
					type: "input",
					content: args.task,
					requestId: `delegate-continue:${api.taskId}`,
					notify: { taskId: api.taskId, key: SETTLED_KEY },
				} as const;
				await (await api.conversation(childId as never, context))!.submit(request, context);
				// The continuation is spent only now (record write LAST): a throw above leaves the count
				// untouched, and a replay re-runs configure (idempotent) + submit (deduped on this task id).
				// Residual window: a crash between submit and this write replays into the settled check
				// above (child now running) and gets a child_running refusal; its answer still lands in
				// the child transcript and the chunk was not spent.
				options.onChildBudget?.(String(childRef), { ...record, startedAt, deadline, maxTurns: CONTINUE_MAX_TURNS, continuations: record.continuations + 1 });
			} catch (error) {
				limiter.release(fgKey);
				throw error;
			}
			const checkpoint: ParkCheckpoint = { childId, deadline, agent: record.agent };
			return { kind: "sleep" as const, signals: [SubmissionSettled.key(SETTLED_KEY), DelegateCancelledSignal.key(foregroundCancelKey(api.taskId))], until: deadline, checkpoint };
		},
		async cancel(_args, api, context) {
			const parked = api.checkpoint as ParkCheckpoint | undefined;
			limiter.release(foregroundCancelKey(api.taskId));
			if (parked) await abortChild(api as never, parked.childId, context as never);
		},
	});

	const runParams = {
		runId: opt(str({ minLength: 1, description: "The background run id from the delegate call's result (e.g. run-<call id>)." })),
		conversationId: opt(str({ minLength: 1, description: "The background subagent's child chat id, instead of the run id." })),
	};

	function runRef(args: { runId?: string; conversationId?: string }): { runId?: string; conversationId?: string } {
		return { runId: args.runId, conversationId: args.conversationId };
	}

	const waitTool = defineTool({
		name: DELEGATE_WAIT_TOOL_NAME,
		description: "Block until a background delegate run ends or its deadline passes. If done, return its capped answer (the same capped answer the reporter posts back into this chat); if cancelled, timed out, or otherwise not done, return an error naming the status/reason and child chat. Pass exactly one of the runId from the background delegate call's result or the child conversationId. Parks until the run ends or its deadline passes.",
		parameters: obj(runParams),
		callers: ["model"],
		replay: "safe",
		async execute(args, api, context) {
			const { runId, conversationId } = runRef(args);
			if (runId === undefined && conversationId === undefined)
				return textResult("delegate_wait needs runId (from the background delegate result) or conversationId (the child chat id).", true, { status: "invalid" });
			const record = await findAnchor(api, context, runId, conversationId);
			if (!record) {
				// DELEGATE-FOLD D2: the anchor scan missed (exact-match/scope), but a durable receipt
				// still proves the run finished — return it as finished, never as a running record.
				const receipt = await findDelegateReceipt(api, context, { runId, conversationId });
				if (receipt) {
					const details: { [key: string]: JsonValue } = { agent: receipt.agent, status: receipt.status, background: true, runId: receipt.runId };
					if (receipt.conversationId !== undefined) details.conversationId = receipt.conversationId;
					return textResult(delegateWaitText(receipt), receipt.status !== "done", details, details);
				}
				return textResult(`No background delegate run ${runId !== undefined ? `"${runId}" ` : ""}in this chat. Background runs are started with delegate background:true; the run id is in that call's result.`, true, { status: "not_found", ...(runId !== undefined ? { runId } : {}) });
			}
			const input = record.input as unknown as DelegateAnchorInput;
			const result = anchorOutcome(record);
			if (result) {
				const details: { [key: string]: JsonValue } = { agent: result.agent, status: result.status, background: true, runId: result.runId };
				if (result.conversationId !== undefined) details.conversationId = result.conversationId;
				return textResult(delegateWaitText(result), result.status !== "done", details, details);
			}
			const checkpoint = "checkpoint" in record.state ? (record.state.checkpoint as Partial<DelegateAnchorState>) : undefined;
			const childId = checkpoint?.phase === "wait" ? checkpoint.childId : undefined;
			if (api.now() >= input.deadline)
				return textResult(`Background delegate ${input.agent} (run ${input.runId}) has not finished by its deadline and is being aborted.${childId !== undefined ? ` Its partial transcript is child chat ${childId}.` : ""}`, true, { agent: input.agent, status: "timeout", background: true, runId: input.runId, ...(childId !== undefined ? { conversationId: childId } : {}) });
			return { kind: "sleep" as const, until: Math.min(api.now() + DELEGATE_WAIT_POLL_MS, input.deadline), checkpoint: { runId: input.runId } };
		},
	});

	const cancelTool = defineTool({
		name: DELEGATE_CANCEL_TOOL_NAME,
		description: "Request cancellation of a background delegate run by signalling its anchor, which aborts the subagent. The run reports as cancelled once the child settles or reaches its deadline; delegate_wait returns at that point, or at the deadline with timeout if the child has not settled. Pass exactly one of the runId from the background delegate call's result or the child conversationId.",
		parameters: obj(runParams),
		callers: ["model"],
		replay: "safe",
		async execute(args, api, context) {
			const { runId, conversationId } = runRef(args);
			if (runId === undefined && conversationId === undefined)
				return textResult("delegate_cancel needs runId (from the background delegate result) or conversationId (the child chat id).", true, { status: "invalid" });
			const outcome = await requestDelegateCancel(api, context, { runId, conversationId });
			if (outcome.outcome === "not_found")
				return textResult(`No background delegate run ${runId !== undefined ? `"${runId}" ` : ""}in this chat. Nothing was cancelled.`, true, { status: "not_found", ...(runId !== undefined ? { runId } : {}) });
			if (outcome.outcome === "finished")
				return textResult(`Background delegate ${outcome.agent} (run ${outcome.runId}) already finished with status ${outcome.status}; nothing to cancel.`, outcome.status !== "done", { agent: outcome.agent, status: outcome.status, background: true, runId: outcome.runId });
			return textResult(`Cancellation requested for background delegate ${outcome.agent} (run ${outcome.runId}). Its anchor will abort the subagent and report it as cancelled; delegate_wait with runId "${outcome.runId}" returns once that has happened.`, false, { agent: outcome.agent, status: "cancelling", background: true, runId: outcome.runId });
		},
	});

	return { tools: [delegateTool, continueTool, waitTool, cancelTool], tasks: [anchorTask, reporterTask], delegateTool, continueTool, waitTool, cancelTool, counts: () => ({ running: limiter.size, max: maxNow() }) };
}

/** The foreground/background `delegate` tool on its own (the bundle's tasks/tools are in createDelegateTools). */
export function createDelegateTool(options: DelegateToolOptions = {}) {
	return createDelegateTools(options).delegateTool;
}

/** Removing this stub from a conversation switches delegates off there (same pattern as mcpStub). */
export function delegateOffStub() {
	return defineExtension({ name: DELEGATE_EXTENSION, tools: [] });
}

/** Cap for the task text carried in spawn-time details (display only; see the api.details call). */
export const DELEGATE_DETAILS_TASK_MAX = 500;

export function capDetailTask(task: string): string {
	return task.length > DELEGATE_DETAILS_TASK_MAX ? `${task.slice(0, DELEGATE_DETAILS_TASK_MAX)}…` : task;
}

/** What the browser shows for one subagent: the role, the child chat to open, and (while running) the task. */
export interface DelegateDetails {
	conversationId: string | number;
	agent: string;
	status?: string;
	task?: string;
}

export type RunningSubagent = DelegateDetails & { taskId: number; task: string };

// Running subagents for the browser strip. Reads the live tool slots of a view: a delegate call that is
// parked (sleeping) — or in the brief running window before it parks — with its spawn-time details.
// Finished calls are not live slots, so they drop out; their transcript rows carry the result details.
// Same rule as pendingQuestions/pendingPushes in ask.ts/push-approval.ts.
export function runningSubagents(docs: Record<string, unknown> | undefined): RunningSubagent[] {
	const slots = (docs?.["pi.live"] as { tools?: unknown[] } | undefined)?.tools;
	if (!Array.isArray(slots)) return [];
	const out: RunningSubagent[] = [];
	for (const slot of slots) {
		if (!slot || typeof slot !== "object") continue;
		const s = slot as { name?: unknown; status?: unknown; taskId?: unknown; details?: unknown };
		if ((s.name !== DELEGATE_TOOL_NAME && s.name !== DELEGATE_CONTINUE_TOOL_NAME) || (s.status !== "sleeping" && s.status !== "running") || typeof s.taskId !== "number") continue;
		const d = s.details as Partial<DelegateDetails> | undefined;
		if (!d || (typeof d.conversationId !== "string" && typeof d.conversationId !== "number") || typeof d.agent !== "string") continue;
		out.push({ taskId: s.taskId, conversationId: d.conversationId, agent: d.agent, task: typeof d.task === "string" ? d.task : "" });
	}
	return out;
}
