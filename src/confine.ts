import { FOLDER_RE } from "./chat-folder.js";

// Per-chat confinement, as the app sends it to the runner (see runner/confine.ts for the enforcement).
// A chat in folder F may only touch /workspace/F. A folder with the "workspace" scope (orchestrator) may
// touch the whole workspace. The runner refuses anything else.
// `internet` is the folder's internet switch (absent or false = off): a sandboxed command then has no network.
export type ConfineScope = { folder: string; orchestrator: boolean; internet?: boolean };

// The scope for one chat: its folder and the folder's workspace scope. Folderless chats no longer exist:
// every chat has an effective folder (its chosen folder, or the deterministic chat-<id> unfiled folder),
// so "" — and anything that is not a valid folder name — gets no scope.
export function scopeFor(folder: string, orchestrator: boolean | undefined, internet?: boolean): ConfineScope | undefined {
	if (typeof folder !== "string" || !FOLDER_RE.test(folder)) return undefined;
	// The internet key is sent only when on, so the scope of a chat without internet keeps its previous shape.
	return internet === true ? { folder, orchestrator: orchestrator === true, internet: true } : { folder, orchestrator: orchestrator === true };
}
