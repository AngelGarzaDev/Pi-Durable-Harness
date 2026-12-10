import type { Context } from "@earendil-works/chord/context";
import type { RemoteExecutionEnv } from "./tools/remote-env.js";

// A folder's rules are its AGENTS.md file (single source; see folder-rules.ts). The chat box holds only per-chat notes.
export const AGENTS_FILE = "AGENTS.md";
// Marker of the block that step 3 copied into chat boxes. Only used to strip those old copies.
export const AGENTS_HEADER = "--- AGENTS.md from this chat's folder ---";
// No length limit (user 2026-12-10): the folder dialog shows a character/word count instead. Saves are still
// bounded by the transports (WebSocket and runner bodies, 16 MiB each), not by an AGENTS.md-specific cap.

// The folder rules first, then the chat's own text. Empty parts are left out.
export function combineInstructions(rules: string | undefined, chat: string | undefined): string {
	return [rules, chat].map((t) => (t ?? "").trim()).filter((t) => t !== "").join("\n\n");
}

// The chat text without a copy of AGENTS.md that an earlier version put into it.
export function stripLegacyBlock(text: string): string {
	const at = text.indexOf(AGENTS_HEADER);
	return (at >= 0 ? text.slice(0, at) : text).trim();
}

export type AgentsRead = { found: false } | { found: true; text: string } | { error: string };

// Reads AGENTS.md in the folder through the runner. A missing file is not an error; a runner failure is.
export async function readFolderAgents(env: Pick<RemoteExecutionEnv, "exec">, folder: string, context: Context): Promise<AgentsRead> {
	const probe = await env.exec(["test", "-f", AGENTS_FILE], { cwd: folder }, context);
	if (!probe.ok) return { error: "Could not reach the runner." };
	if (probe.value.exitCode !== 0) return { found: false };
	let text = "";
	const read = await env.exec(["cat", "--", AGENTS_FILE], {
		cwd: folder,
		onOutput: (chunk) => {
			text += chunk;
		},
	}, context);
	if (!read.ok || read.value.exitCode !== 0) return { error: `Could not read ${AGENTS_FILE} in the folder.` };
	return { found: true, text };
}

// The workspace location line. Written into a new folder's AGENTS.md and always added to the model's instructions,
// so the model knows where it works even if the file is edited or compacted away. A chat with no folder uses the root.
export function workspaceLocationText(folder: string | undefined, workspaceRoot = "/workspace"): string {
	const where = folder ? `${workspaceRoot}/${folder}` : workspaceRoot;
	return `Your workspace for this chat is ${where}. Read and write files there; bash starts there.`;
}

// The AGENTS.md written for a folder that has none yet: a title and the location line. Users can edit it freely.
export function newAgentsFileText(folder: string, workspaceRoot = "/workspace"): string {
	return `# ${folder}\n\n${workspaceLocationText(folder, workspaceRoot)}\n`;
}
