// The `delegate` tool (D5/D6): spawns a task-owned child conversation (Pi Durable 1.9.0
// "Abort and Subagents" pattern), gives it the role's instructions, submits the task with a
// settled-notification, and parks until the child answers or the deadline passes. The child
// starts as a copy of the parent's agent (model, extensions, tools, cwd), so it inherits the
// parent chat's permissions exactly — everything the parent selected stays selected, and
// everything the parent removed stays removed. The one removal is this `delegate` extension
// itself: subagents cannot create subagents (no inception). Its file/shell tools run in the
// runner via the same RemoteExecutionEnv as the parent, so no new credentials.
import { AgentDoc, configure, defineExtension, defineTool, SubmissionSettled } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { obj, oneOf, str } from "@earendil-works/pi-schema";
import { DELEGATE_ROLE_SPECS, DELEGATE_ROLES, delegateRoleSpec } from "./roles.js";

export const DELEGATE_TOOL_NAME = "delegate";
export const DELEGATE_EXTENSION = "delegate";
/** Inline answer cap (owner decision m00159): head plus a pointer to the full child transcript. */
export const DELEGATE_MAX_ANSWER_CHARS = 12000;
export const DELEGATE_DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const SETTLED_KEY = "answered";

export interface DelegateToolOptions {
	/** Register a new child conversation id with its parent's folder (D4; harness/server own the maps). */
	onChildCreated?: (childId: string, parentId: string) => void;
	/** Hard deadline per delegate run. Default 10 minutes (owner decision). Tests inject small values. */
	timeoutMs?: number;
	/**
	 * The global cap on simultaneously running subagents (Settings > General > "Max subagents").
	 * A number, or a getter re-read at each spawn (the harness passes DelegateSettings.maxRunning so
	 * saving the setting applies at once). Default: the settings default (4) via DEFAULT_MAX_SUBAGENTS.
	 */
	maxSubagents?: number | (() => number);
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

type ParkCheckpoint = { childId: number | string; deadline: number };

function stub(name: string) {
	return defineExtension({ name, tools: [] });
}

/**
 * The child's extension selection with `delegate` removed, preserving the parent's selection.
 * configure() replaces the stored selection as a whole, so passing only {remove:[delegate]} would
 * silently drop the parent's own removals (disabled MCP servers, the browser stub, no-tools, ...)
 * that the task-owned copy just carried over. Merge instead: an explicit list loses the name, an
 * add/remove object gains it in remove, and no selection (default: everything installed) gains
 * a remove list with just it.
 */
function selectionWithoutDelegate(selection: unknown) {
	if (Array.isArray(selection)) return selection.filter((name) => name !== DELEGATE_EXTENSION).map((name) => stub(String(name)));
	const obj = (selection ?? {}) as { add?: unknown; remove?: unknown };
	const add = Array.isArray(obj.add) ? obj.add.map((name) => stub(String(name))) : undefined;
	const removeNames = [...(Array.isArray(obj.remove) ? obj.remove.map(String) : []), DELEGATE_EXTENSION];
	return { ...(add ? { add } : {}), remove: [...new Set(removeNames)].map(stub) };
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

function textResult(text: string, isError: boolean, structuredOutput: { [key: string]: JsonValue }, details?: { [key: string]: JsonValue }) {
	return { output: [{ type: "text" as const, text }], isError, structuredOutput, ...(details ? { details } : {}) };
}

export function createDelegateTool(options: DelegateToolOptions = {}) {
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

	return defineTool({
		name: DELEGATE_TOOL_NAME,
		// Order matters (DG2): benefit first, roles, behaviour, the parallel rule (with its cost
		// phrase) in the middle, and the self-contained-task rule last — the cost warning must not
		// be the final thing the model reads.
		description:
			"Hand a self-contained task to a subagent: a fresh child conversation with its own clean context. Use it to keep long investigation, review or planning out of this chat, and to run independent work at the same time.\n\n" +
			`Roles (agent):\n${DELEGATE_ROLES.map((role) => `- ${role}: ${DELEGATE_ROLE_SPECS[role].summary}`).join("\n")}\n\n` +
			`This chat waits for the answer, up to ${Math.round(timeoutMs / 60000)} minutes. The answer comes back inline (capped at ${DELEGATE_MAX_ANSWER_CHARS.toLocaleString("en-US")} characters); the full transcript stays in the subagent's own chat. The subagent works in the same workspace folder and inherits this chat's tools and permissions exactly, except it cannot create subagents of its own.\n\n` +
			"When several delegate tasks are independent of each other, issue the delegate calls in the same block so they run in parallel and you receive the answers together. Each call is a full extra model run, so only parallelize tasks that do not depend on each other's results.\n\n" +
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
		}),
		replay: "safe",
		async execute(args, api, context) {
			const fgKey = `fg:${api.taskId}`;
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
						for (const e of page.items) {
							const m = (e as { model?: unknown }).model;
							if (Array.isArray(m) && (m[0] as { role?: string })?.role === "assistant") return assistantText(m);
						}
						return "";
					}, context);
					const capped =
						answer.length > DELEGATE_MAX_ANSWER_CHARS
							? `${answer.slice(0, DELEGATE_MAX_ANSWER_CHARS)}\n…[truncated ${answer.length - DELEGATE_MAX_ANSWER_CHARS} chars; full answer is in child chat ${childId}]`
							: answer;
					limiter.release(fgKey);
					return textResult(capped || `(delegate ${spec.role} returned an empty answer)`, false, {
						agent: spec.role,
						status: "done",
						conversationId: childId,
						answerChars: answer.length,
					}, { agent: spec.role, status: "done", conversationId: childId });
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
				return { kind: "sleep" as const, signals: [SubmissionSettled.key(SETTLED_KEY)], until: parked.deadline, checkpoint: parked };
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
				// its permissions are the parent's. Remove only `delegate` — merged into the copied
				// selection, since configure() replaces it as a whole: no subagent inception.
				const copied = (await tx.doc(AgentDoc, created.id)).extensions;
				await configure(tx, created.id, {
					extensions: selectionWithoutDelegate(copied),
					instructions: spec.prompt,
					maxTurns: spec.maxTurns,
				});
				return created.id;
			}, context);
			} catch (error) {
				limiter.release(fgKey);
				throw error;
			}
			options.onChildCreated?.(String(childId), parentId);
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
			const deadline = api.now() + timeoutMs;
			const checkpoint: ParkCheckpoint = { childId, deadline };
			return { kind: "sleep" as const, signals: [SubmissionSettled.key(SETTLED_KEY)], until: deadline, checkpoint };
		},
		async cancel(_args, api, context) {
			const parked = api.checkpoint as ParkCheckpoint | undefined;
			limiter.release(`fg:${api.taskId}`);
			if (parked) await abortChild(api as never, parked.childId, context as never);
		},
	});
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
		if (s.name !== DELEGATE_TOOL_NAME || (s.status !== "sleeping" && s.status !== "running") || typeof s.taskId !== "number") continue;
		const d = s.details as Partial<DelegateDetails> | undefined;
		if (!d || (typeof d.conversationId !== "string" && typeof d.conversationId !== "number") || typeof d.agent !== "string") continue;
		out.push({ taskId: s.taskId, conversationId: d.conversationId, agent: d.agent, task: typeof d.task === "string" ? d.task : "" });
	}
	return out;
}
