// Runner side of Agent VCS recording (docs/AGENT-VCS.md amendment 9): the app extension (src/avc.ts) posts
// conversation/entry/tool ids here; this module runs the `avc` binary in the chat's workspace clone with
// execFile (no shell), cwd at the workspace root and AVC_STORE/AVC_WORKSPACE in the environment. The runner
// holds no credentials and AVC_STORE is configured by the deployment; without it these endpoints answer 501
// and recording is simply off. Path confinement is re-checked here against the request scope, and the target
// directory must be an avc workspace (`.avc/workspace` marker) before anything runs — except /v1/avc/ensure,
// which provisions that workspace in an empty folder at run start (see handleAvcEnsure below).
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { insideRoot } from "./guard.js";

export const AVC_TIMEOUT_MS = 30_000;

export type AvcExecResult = { stdout: string; stderr: string; exitCode: number };
export type AvcExec = (bin: string, args: readonly string[], opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<AvcExecResult>;

export type AvcDeps = {
	// Real workspace root on this host (server ROOT, already realpath'd).
	root: string;
	// Virtual root the app/agent sees ("/workspace").
	virtualRoot: string;
	// avc store directory; unset = recording off (501).
	storeDir?: string;
	bin?: string;
	exec?: AvcExec;
	env?: NodeJS.ProcessEnv;
	// Host dir for the request's scope (or the root when unscoped): the fallback when the payload names no workspace.
	scopeBase?: string;
	// Whether a virtual path is inside the caller's workspace (server insideWorkspace, scope-aware).
	isInsideVirtual?: (virtualPath: string) => boolean;
	timeoutMs?: number;
};

export type AvcResponse = { status: number; body: Record<string, unknown> };

export const defaultAvcExec: AvcExec = (bin, args, opts) =>
	new Promise((resolveExec) => {
		execFile(bin, [...args], { cwd: opts.cwd, env: opts.env, timeout: opts.timeoutMs, maxBuffer: 1024 * 1024, shell: false }, (error, stdout, stderr) => {
			const out = String(stdout ?? "");
			const errText = String(stderr ?? "");
			if (!error) {
				resolveExec({ stdout: out, stderr: errText, exitCode: 0 });
				return;
			}
			const code = (error as { code?: unknown }).code;
			// A nonzero exit keeps avc's own stderr; execFile's boilerplate message is only surfaced when
			// avc printed nothing (spawn failure, timeout kill).
			const shownStderr = errText || (typeof code === "number" ? "" : String(error.message ?? error));
			resolveExec({ stdout: out, stderr: shownStderr, exitCode: typeof code === "number" ? code : -1 });
		});
	});

function str(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

function fail(status: number, error: string): AvcResponse {
	return { status, body: { ok: false, error } };
}

// Convert a tool-call path argument to a path relative to the avc workspace. Returns undefined when the
// payload carries no path, null when the path is outside that workspace or traverses out of it. Absolute
// paths are matched against the workspace's own virtual prefix (e.g. /workspace/team), not just the root:
// a file at /workspace/team/notes/todo.md in workspace /workspace/team records as notes/todo.md.
export function toWorkspaceRelative(payloadPath: unknown, virtualRoot: string, workspacePrefix: string = virtualRoot): string | undefined | null {
	if (payloadPath === undefined || payloadPath === null || payloadPath === "") return undefined;
	if (typeof payloadPath !== "string") return null;
	if (payloadPath === workspacePrefix) return null;
	let rel = payloadPath;
	if (rel.startsWith(workspacePrefix + "/")) rel = rel.slice(workspacePrefix.length + 1);
	else if (rel.startsWith("/")) return null;
	while (rel.startsWith("./")) rel = rel.slice(2);
	if (rel === "" || rel === ".") return null;
	const parts = rel.split("/").filter((part) => part !== "" && part !== ".");
	if (parts.length === 0 || parts.some((part) => part === "..")) return null;
	return parts.join("/");
}

function resolveCandidateDir(deps: AvcDeps, body: Record<string, unknown>): { dir: string; virtual: string } | { response: AvcResponse } {
	const rootReal = deps.root;
	let candidateHost: string;
	const workspaceRaw = body.workspace;
	if (typeof workspaceRaw === "string" && workspaceRaw !== "") {
		let virtual = workspaceRaw;
		if (!virtual.startsWith("/")) virtual = `${deps.virtualRoot}/${virtual.replace(/^\.\//, "")}`;
		if (deps.isInsideVirtual && !deps.isInsideVirtual(virtual)) return { response: fail(400, "avc workspace is outside the workspace") };
		if (virtual === deps.virtualRoot) candidateHost = rootReal;
		else if (virtual.startsWith(deps.virtualRoot + "/")) candidateHost = rootReal + virtual.slice(deps.virtualRoot.length);
		else return { response: fail(400, "avc workspace is outside the workspace") };
	} else {
		candidateHost = deps.scopeBase ?? rootReal;
	}
	let dir: string;
	try {
		dir = realpathSync(candidateHost);
	} catch {
		return { response: fail(404, "avc workspace not found") };
	}
	if (!insideRoot(rootReal, dir)) return { response: fail(400, "avc workspace is outside the workspace") };
	let isDir = false;
	try {
		isDir = statSync(dir).isDirectory();
	} catch {
		return { response: fail(404, "avc workspace not found") };
	}
	if (!isDir) return { response: fail(404, "avc workspace not found") };
	const virtual = dir === rootReal ? deps.virtualRoot : `${deps.virtualRoot}${dir.slice(rootReal.length)}`;
	return { dir, virtual: virtual.startsWith(deps.virtualRoot) ? virtual : deps.virtualRoot };
}

function resolveAvcDir(deps: AvcDeps, body: Record<string, unknown>): { dir: string } | { response: AvcResponse } {
	const resolved = resolveCandidateDir(deps, body);
	if ("response" in resolved) return resolved;
	if (!existsSync(join(resolved.dir, ".avc", "workspace"))) return { response: fail(404, "no avc workspace at that path (missing .avc/workspace)") };
	return { dir: resolved.dir };
}

// The avc workspace name for a folder provisioned by handleAvcEnsure: the folder basename sanitized to the
// avc name rules (^[a-z0-9][a-z0-9-]{0,40}$), so app-created folders like pdw-chat-1 keep their own name.
export function deriveAvcWorkspaceName(virtual: string): string | undefined {
	const base = virtual.split("/").filter((part) => part !== "").pop() ?? "";
	const cleaned = base
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/^[^a-z0-9]+/, "")
		.replace(/-+$/, "")
		.slice(0, 41)
		.replace(/-+$/, "");
	return /^[a-z0-9][a-z0-9-]{0,40}$/.test(cleaned) ? cleaned : undefined;
}

function storeDirOf(deps: AvcDeps): string | undefined {
	return deps.storeDir ?? str((deps.env ?? process.env).AVC_STORE);
}

function avcExecContext(deps: AvcDeps, body: Record<string, unknown>, storeDir: string, dir: string): { env: NodeJS.ProcessEnv; bin: string; actor: string } {
	const envBase = deps.env ?? process.env;
	const conversationId = str(body.conversationId) ?? "";
	const actor = str(body.actor) ?? str(envBase.AVC_ACTOR) ?? `chat-${conversationId}`;
	return {
		env: { ...envBase, AVC_STORE: storeDir, AVC_WORKSPACE: dir, AVC_ACTOR: actor },
		bin: deps.bin ?? str(envBase.AVC_BIN) ?? "avc",
		actor,
	};
}

// The virtual prefix of the workspace the payload names (absolute), or null when it names none. Mirrors the
// normalization in resolveAvcDir.
function virtualWorkspaceOf(deps: AvcDeps, body: Record<string, unknown>): string | null {
	const workspaceRaw = body.workspace;
	if (typeof workspaceRaw !== "string" || workspaceRaw === "") return null;
	return workspaceRaw.startsWith("/") ? workspaceRaw : `${deps.virtualRoot}/${workspaceRaw.replace(/^\.\//, "")}`;
}

async function executeAvc(deps: AvcDeps, body: Record<string, unknown>, args: readonly string[]): Promise<AvcResponse> {
	const storeDir = storeDirOf(deps);
	if (!storeDir) return fail(501, "AVC_STORE is not set in the runner");
	const resolved = resolveAvcDir(deps, body);
	if ("response" in resolved) return resolved.response;
	const { env, bin } = avcExecContext(deps, body, storeDir, resolved.dir);
	const exec = deps.exec ?? defaultAvcExec;
	try {
		const result = await exec(bin, args, { cwd: resolved.dir, env, timeoutMs: deps.timeoutMs ?? AVC_TIMEOUT_MS });
		if (result.exitCode !== 0) return { status: 200, body: { ok: false, exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr } };
		return { status: 200, body: { ok: true, stdout: result.stdout, stderr: result.stderr } };
	} catch (error) {
		return { status: 200, body: { ok: false, exitCode: -1, stdout: "", stderr: error instanceof Error ? error.message : String(error) } };
	}
}

export async function handleAvcRecord(body: Record<string, unknown>, deps: AvcDeps): Promise<AvcResponse> {
	const conversationId = str(body.conversationId);
	const entryId = str(body.entryId);
	const toolCallId = str(body.toolCallId);
	const toolName = str(body.toolName);
	if (!conversationId || !entryId || !toolCallId || !toolName) return fail(400, "conversationId, entryId, toolCallId and toolName are required");
	const rel = toWorkspaceRelative(body.path, deps.virtualRoot, virtualWorkspaceOf(deps, body) ?? deps.virtualRoot);
	if (rel === null) return fail(400, "avc path is outside the workspace");
	const args = ["record", ...(rel ? [rel] : []), "--session", conversationId, "--entry", entryId, "--tool", toolName, "--call", toolCallId];
	return executeAvc(deps, body, args);
}

export async function handleAvcSnapshot(body: Record<string, unknown>, deps: AvcDeps): Promise<AvcResponse> {
	const conversationId = str(body.conversationId);
	const entryId = str(body.entryId);
	if (!conversationId || !entryId) return fail(400, "conversationId and entryId are required");
	return executeAvc(deps, body, ["snapshot", "--session", conversationId, "--entry", entryId]);
}

// Provision the chat folder's avc workspace before the run's first tool runs (called from the app's
// beforeRequest hook). Policy, deliberately narrow:
// - a folder that already has a `.avc/workspace` marker is left alone ({created:false});
// - an EMPTY folder gets a workspace cloned from current main (`avc ws create`), named after the folder;
// - a folder containing ONLY the app-written AGENTS.md (named folder chats get one before the first run)
//   is provisioned the same way: AGENTS.md is set aside, main is cloned in, then AGENTS.md is restored
//   verbatim and recorded as the first op (tool `avc-ensure`; amendment 12);
// - any other non-empty folder without a marker is REFUSED (409): recording stays off for that folder
//   until an admin creates/imports a workspace there. We never materialize main over existing files, never adopt a
//   pre-existing tree silently, and never walk up to an ancestor workspace — each confined chat folder is
//   its own clone, which keeps concurrent chats isolated and landing bases honest. Root/orchestrator
//   chats resolve to the workspace root, where an admin-provisioned marker (or the same refusal) applies.
export async function handleAvcEnsure(body: Record<string, unknown>, deps: AvcDeps): Promise<AvcResponse> {
	const conversationId = str(body.conversationId);
	if (!conversationId) return fail(400, "conversationId is required");
	const storeDir = storeDirOf(deps);
	if (!storeDir) return fail(501, "AVC_STORE is not set in the runner");
	const resolved = resolveCandidateDir(deps, body);
	if ("response" in resolved) return resolved.response;
	const marker = join(resolved.dir, ".avc", "workspace");
	if (existsSync(marker)) {
		let name = "";
		try {
			name = readFileSync(marker, "utf8").trim();
		} catch {
			name = "";
		}
		return { status: 200, body: { ok: true, created: false, workspace: name, path: resolved.virtual } };
	}
	let entries: string[];
	try {
		entries = readdirSync(resolved.dir).filter((entry) => entry !== ".avc");
	} catch {
		return fail(404, "avc workspace not found");
	}
	const name = deriveAvcWorkspaceName(resolved.virtual);
	if (!name) return fail(400, "cannot derive an avc workspace name from the folder path");
	const agentsPath = join(resolved.dir, "AGENTS.md");
	let agentsBytes: Buffer | null = null;
	if (entries.length > 0) {
		// Named folder chats get an app-written AGENTS.md before the first run, so a folder holding only
		// that file is still fresh: set it aside, clone main in, then restore and record it (amendment 12).
		// Anything else present is a pre-existing tree we must not adopt silently.
		let onlyAgents = false;
		if (entries.length === 1 && entries[0] === "AGENTS.md") {
			try {
				const st = statSync(agentsPath);
				if (st.isFile() && st.size <= 1024 * 1024) {
					agentsBytes = readFileSync(agentsPath);
					onlyAgents = true;
				}
			} catch {
				onlyAgents = false;
			}
		}
		if (!onlyAgents) {
			return fail(409, "no avc workspace at that path and the folder is not empty; recording stays off for this folder until an admin creates a workspace there");
		}
		try {
			unlinkSync(agentsPath);
		} catch (error) {
			return fail(500, error instanceof Error ? error.message : String(error));
		}
	}
	const { env, bin, actor } = avcExecContext(deps, body, storeDir, resolved.dir);
	const exec = deps.exec ?? defaultAvcExec;
	try {
		const result = await exec(bin, ["ws", "create", name, "--path", resolved.dir, "--actor", actor], { cwd: resolved.dir, env, timeoutMs: deps.timeoutMs ?? AVC_TIMEOUT_MS });
		if (result.exitCode !== 0) {
			if (agentsBytes) {
				try {
					writeFileSync(agentsPath, agentsBytes);
				} catch {
					/* best-effort restore */
				}
			}
			const detail = (result.stderr || result.stdout).trim();
			return fail(409, `avc ws create failed (exit ${result.exitCode})${detail ? `: ${detail}` : ""}`);
		}
		let agentsMdRecorded = false;
		if (agentsBytes) {
			writeFileSync(agentsPath, agentsBytes);
			try {
				const rec = await exec(bin, ["record", "AGENTS.md", "--session", conversationId, "--tool", "avc-ensure"], { cwd: resolved.dir, env, timeoutMs: deps.timeoutMs ?? AVC_TIMEOUT_MS });
				agentsMdRecorded = rec.exitCode === 0;
			} catch {
				agentsMdRecorded = false;
			}
		}
		return { status: 200, body: { ok: true, created: true, workspace: name, path: resolved.virtual, ...(agentsBytes ? { agentsMd: true, agentsMdRecorded } : {}) } };
	} catch (error) {
		if (agentsBytes) {
			try {
				writeFileSync(agentsPath, agentsBytes);
			} catch {
				/* best-effort restore */
			}
		}
		return fail(500, error instanceof Error ? error.message : String(error));
	}
}
