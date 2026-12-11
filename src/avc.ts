// Agent VCS recording (docs/AGENT-VCS.md amendment 9): a Pi Durable extension that reports every finished
// tool call to the runner, which runs `avc record` in the chat's workspace (the app container cannot see
// the workspace; the runner can). The app-side hook only captures ids: conversationId + assistant EntryId +
// toolCallId + tool name + (for write/edit) the path argument. Bash ground truth is the runner-side
// checkpoint/scan, correlated by toolCallId. Installed only when AVC_RECORDING=1 (see src/config.ts and
// src/harness.ts); every failure is logged and swallowed — recording must never break a chat.
import { defineExtension, GenerationTask, hook, type EntryRecord } from "@earendil-works/pi-durable";
import type { ConfineScope } from "./confine.js";

export const AVC_EXTENSION = "avc";
export const AVC_TIMEOUT_MS = 30_000;
// The virtual workspace root the agent sees; the runner maps it onto its mounted directory.
const AVC_VIRTUAL_ROOT = "/workspace";
// Only these tools carry a file path argument worth recording path-scoped; everything else records pathless
// (the runner/full scan finds what actually changed).
const AVC_PATH_TOOLS = new Set(["write", "edit"]);

export type AvcOptions = {
	runnerUrl: string;
	runnerToken: string;
	// Per-chat switch, when the caller wants one; undefined means always on (the config flag gates install).
	enabled?: (conversationId: string) => boolean;
	// The chat's confinement scope, sent as x-confine so the runner scopes the workspace path to the chat folder.
	scopeOf?: (conversationId: string) => ConfineScope | undefined;
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	onError?: (message: string) => void;
};

export type AvcRecordPayload = {
	conversationId: string;
	workspace: string;
	entryId: string;
	toolCallId: string;
	toolName: string;
	path?: string;
};

export type AvcSnapshotPayload = {
	conversationId: string;
	workspace: string;
	entryId: string;
};

export type AvcEnsurePayload = {
	conversationId: string;
	workspace: string;
};

function report(opts: AvcOptions, message: string): void {
	if (opts.onError) opts.onError(message);
	else console.error(message);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// The virtual path of the chat's workspace folder, as the runner expects it in the payload.
export function avcWorkspaceForScope(scope: ConfineScope | undefined): string {
	return scope && scope.folder ? `${AVC_VIRTUAL_ROOT}/${scope.folder}` : AVC_VIRTUAL_ROOT;
}

// The file path argument of a write/edit tool call, when present. Other tools never contribute a path.
export function toolCallPath(toolName: string, args: unknown): string | undefined {
	if (!AVC_PATH_TOOLS.has(toolName)) return undefined;
	if (!args || typeof args !== "object") return undefined;
	const path = (args as { path?: unknown }).path;
	return typeof path === "string" && path !== "" ? path : undefined;
}

function messagesOf(entry: EntryRecord | undefined): unknown[] {
	const model = (entry as { model?: unknown } | undefined)?.model;
	return Array.isArray(model) ? model : [];
}

type AssistantCall = { id: string; name: string; args: unknown };

// Pair the assistant entry's toolCall blocks with the round's tool-result entries, by toolCallId. A result
// without a matching call (assistant entry unreadable) still records, under the result's own tool name.
export function buildAvcRecords(input: {
	conversationId: string;
	workspace: string;
	entryId: string;
	assistant: EntryRecord | undefined;
	results: readonly (EntryRecord | undefined)[];
}): AvcRecordPayload[] {
	const calls = new Map<string, AssistantCall>();
	for (const message of messagesOf(input.assistant)) {
		const content = (message as { content?: unknown }).content;
		if (!Array.isArray(content)) continue;
		for (const block of content as readonly unknown[]) {
			const b = block as { type?: unknown; id?: unknown; name?: unknown; arguments?: unknown };
			if (b.type === "toolCall" && typeof b.id === "string" && typeof b.name === "string") {
				calls.set(b.id, { id: b.id, name: b.name, args: b.arguments });
			}
		}
	}
	const records: AvcRecordPayload[] = [];
	for (const result of input.results) {
		for (const message of messagesOf(result)) {
			const m = message as { role?: unknown; toolCallId?: unknown; toolName?: unknown };
			if (m.role !== "toolResult" || typeof m.toolCallId !== "string") continue;
			const call = calls.get(m.toolCallId);
			const toolName = call?.name ?? (typeof m.toolName === "string" ? m.toolName : "");
			if (!toolName) continue;
			const path = call ? toolCallPath(toolName, call.args) : undefined;
			records.push({
				conversationId: input.conversationId,
				workspace: input.workspace,
				entryId: input.entryId,
				toolCallId: m.toolCallId,
				toolName,
				...(path ? { path } : {}),
			});
		}
	}
	return records;
}

async function postAvc(opts: AvcOptions, conversationId: string, pathname: string, body: AvcRecordPayload | AvcSnapshotPayload | AvcEnsurePayload): Promise<boolean> {
	if (opts.enabled && !opts.enabled(conversationId)) return false;
	const scope = opts.scopeOf?.(conversationId);
	try {
		const res = await (opts.fetchImpl ?? fetch)(`${opts.runnerUrl}${pathname}`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${opts.runnerToken}`,
				...(scope ? { "x-confine": JSON.stringify(scope) } : {}),
			},
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(opts.timeoutMs ?? AVC_TIMEOUT_MS),
		});
		if (!res.ok) {
			report(opts, `avc: runner ${pathname} returned HTTP ${res.status}`);
			return false;
		}
		return true;
	} catch (error) {
		report(opts, `avc: ${pathname} failed: ${errorText(error)}`);
		return false;
	}
}

export async function avcRecord(opts: AvcOptions, payload: AvcRecordPayload): Promise<boolean> {
	return postAvc(opts, payload.conversationId, "/v1/avc/record", payload);
}

export async function avcSnapshot(opts: AvcOptions, payload: AvcSnapshotPayload): Promise<boolean> {
	return postAvc(opts, payload.conversationId, "/v1/avc/snapshot", payload);
}

export async function avcEnsureWorkspace(opts: AvcOptions, payload: AvcEnsurePayload): Promise<boolean> {
	return postAvc(opts, payload.conversationId, "/v1/avc/ensure", payload);
}

export function avcExtension(opts: AvcOptions) {
	return defineExtension({
		name: AVC_EXTENSION,
		hooks: [
			hook(GenerationTask, {
				// Before every request attempt — in particular before the run's first tool runs: make sure the
				// chat folder has an avc workspace (provisioned by the runner from current main when the folder
				// is still empty). Idempotent: a folder with a marker costs one cheap runner check per request.
				beforeRequest: async (_request, api, _context) => {
					try {
						const conversationId = String(api.conversationId);
						if (opts.enabled && !opts.enabled(conversationId)) return undefined;
						await avcEnsureWorkspace(opts, {
							conversationId,
							workspace: avcWorkspaceForScope(opts.scopeOf?.(conversationId)),
						});
					} catch (error) {
						report(opts, `avc: beforeRequest ensure failed: ${errorText(error)}`);
					}
					return undefined;
				},
				// After every tool of the round is terminal: record each finished call with its ids.
				afterTools: async (assistantId, resultIds, api, context) => {
					try {
						const conversationId = String(api.conversationId);
						if (opts.enabled && !opts.enabled(conversationId)) return undefined;
						const workspace = avcWorkspaceForScope(opts.scopeOf?.(conversationId));
						const [assistant, ...results] = await Promise.all([
							api.entry(assistantId, context),
							...resultIds.map((id) => api.entry(id, context)),
						]);
						const records = buildAvcRecords({ conversationId, workspace, entryId: String(assistantId), assistant, results });
						for (const record of records) await avcRecord(opts, record);
					} catch (error) {
						report(opts, `avc: afterTools recording failed: ${errorText(error)}`);
					}
					return undefined;
				},
				// At run end: snapshot the workspace under the conversation/entry ids.
				afterRun: async (run, api) => {
					try {
						const conversationId = String(api.conversationId);
						if (opts.enabled && !opts.enabled(conversationId)) return undefined;
						await avcSnapshot(opts, {
							conversationId,
							workspace: avcWorkspaceForScope(opts.scopeOf?.(conversationId)),
							entryId: String(run.last),
						});
					} catch (error) {
						report(opts, `avc: afterRun snapshot failed: ${errorText(error)}`);
					}
					return undefined;
				},
			}),
		],
	});
}
