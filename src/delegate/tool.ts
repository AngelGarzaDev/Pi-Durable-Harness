// The `delegate` tool (D5/D6): spawns a task-owned child conversation (Pi Durable 1.9.0
// "Abort and Subagents" pattern), configures it as a read-only role, submits the task with a
// settled-notification, and parks until the child answers or the deadline passes. The child
// inherits the parent's agent (model, tools, cwd) minus what configure() removes; its file/shell
// tools run in the runner via the same RemoteExecutionEnv as the parent, so no new credentials.
import { configure, defineExtension, defineTool, SubmissionSettled } from "@earendil-works/pi-durable";
import type { JsonValue } from "@earendil-works/chord/json";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { obj, str } from "@earendil-works/pi-schema";
import { DELEGATE_STRIPPED_EXTENSIONS, delegateRoleSpec, DELEGATE_ROLES } from "./roles.js";

export const DELEGATE_TOOL_NAME = "delegate";
export const DELEGATE_EXTENSION = "delegate";
/** Inline answer cap (owner decision m00159): head plus a pointer to the full child transcript. */
export const DELEGATE_MAX_ANSWER_CHARS = 12000;
export const DELEGATE_DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const SETTLED_KEY = "answered";

export interface DelegateToolOptions {
	/** Register a new child conversation id with its parent's folder (D4; harness/server own the maps). */
	onChildCreated?: (childId: string, parentId: string) => void;
	/** Extra extension names to strip from children (MCP servers are named `mcp:<name>`). */
	stripExtensionNames?: () => string[];
	/** Hard deadline per delegate run. Default 10 minutes (owner decision). Tests inject small values. */
	timeoutMs?: number;
}

type ParkCheckpoint = { childId: number | string; deadline: number };

function stub(name: string) {
	return defineExtension({ name, tools: [] });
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
	return { output: [{ type: "text" as const, text }], isError, structuredOutput };
}

export function createDelegateTool(options: DelegateToolOptions = {}) {
	const timeoutMs = options.timeoutMs ?? DELEGATE_DEFAULT_TIMEOUT_MS;
	const codingTools = createCodingTools().tools ?? [];
	const writeTools = codingTools.filter((t) => t.name === "write" || t.name === "edit");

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
			`agent is one of: ${DELEGATE_ROLES.join(", ")} (all read-only in v1: they can read files and run shell commands but cannot edit). ` +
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
				const stripNames = [...DELEGATE_STRIPPED_EXTENSIONS, ...(options.stripExtensionNames?.() ?? [])];
				await configure(tx, created.id, {
					extensions: { remove: stripNames.map(stub) },
					...(spec.readOnly && writeTools.length > 0 ? { tools: { remove: writeTools } } : {}),
					instructions: spec.prompt,
					maxTurns: spec.maxTurns,
				});
				return created.id;
			}, context);
			options.onChildCreated?.(String(childId), parentId);
			await api.details({ conversationId: childId, agent: spec.role }, context);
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
