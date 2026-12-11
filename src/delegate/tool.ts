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
import { obj, str } from "@earendil-works/pi-schema";
import { DELEGATE_ROLES, delegateRoleSpec } from "./roles.js";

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

function textResult(text: string, isError: boolean, structuredOutput: { [key: string]: JsonValue }) {
	// structuredOutput is for programs; details is the UI channel Pi Durable stores on the tool-result
	// message, and is what the browser badges a subagent result with (role/status/child chat). Same object.
	return { output: [{ type: "text" as const, text }], isError, structuredOutput, details: structuredOutput };
}

export function createDelegateTool(options: DelegateToolOptions = {}) {
	const timeoutMs = options.timeoutMs ?? DELEGATE_DEFAULT_TIMEOUT_MS;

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
		description:
			"Delegate a self-contained task to a subagent (a fresh child conversation with its own clean context) and get its answer back. " +
			`agent is one of: ${DELEGATE_ROLES.join(", ")}. The subagent inherits this chat's tools and permissions exactly, except it cannot create subagents of its own (there is no delegate tool for it). ` +
			"The subagent works in the same workspace folder as this chat. Its answer is returned inline (capped); the full transcript stays in its own chat. " +
			"Use it for independent research, review, or planning whose intermediate steps would clutter this conversation. The subagent cannot see this conversation — put everything it needs in task. " +
			"When several delegate tasks are independent of each other, issue the delegate calls in the same block so they run in parallel and you receive the answers together; each call is a full extra model run, so only parallelize tasks that do not depend on each other's results.",
		parameters: obj({ agent: str(), task: str({ minLength: 1 }) }),
		replay: "safe",
		async execute(args, api, context) {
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
						return textResult(
							`Delegate ${spec.role} did not answer (status ${settled.status}${settled.reason ? `: ${settled.reason}` : ""}). Its transcript is child chat ${childId}.`,
							true,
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
					return textResult(capped || `(delegate ${spec.role} returned an empty answer)`, false, {
						agent: spec.role,
						status: "done",
						conversationId: childId,
						answerChars: answer.length,
					});
				}
				if (api.now() >= parked.deadline) {
					// Fire-and-forget: aborting waits for the child run to settle, and a child stuck in a
					// model request that ignores abort would otherwise block the timeout result forever.
					void abortChild(api as never, parked.childId, context as never);
					return textResult(
						`Delegate ${spec.role} timed out after ${Math.round(timeoutMs / 1000)}s and was aborted. Its partial transcript is child chat ${parked.childId}.`,
						true,
						{ agent: spec.role, status: "timeout", conversationId: parked.childId },
					);
				}
				// Woken without a settlement before the deadline (should not happen): park again.
				return { kind: "sleep" as const, signals: [SubmissionSettled.key(SETTLED_KEY)], until: parked.deadline, checkpoint: parked };
			}

			const parentId = String(api.conversationId);
			const childId = await api.commit(async (tx) => {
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
			options.onChildCreated?.(String(childId), parentId);
			// Details ride the live tool slot for the UI only (the working label and the running-subagents
			// strip in the parent chat read role + task + child chat from them; see src/working.ts).
			// The task is capped: the full text already sits in the call arguments in the transcript.
			await api.details({ conversationId: childId, agent: spec.role, task: String(args.task).slice(0, 500) }, context);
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
			if (parked) await abortChild(api as never, parked.childId, context as never);
		},
	});
}

/** Removing this stub from a conversation switches delegates off there (same pattern as mcpStub). */
export function delegateOffStub() {
	return defineExtension({ name: DELEGATE_EXTENSION, tools: [] });
}
