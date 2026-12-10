// Per-chat confinement, as the app sends it to the runner (see runner/confine.ts for the enforcement).
// A chat in folder F may only touch /workspace/F. A folder with the "orchestrator" switch on may touch the whole
// workspace. The runner refuses anything else.
// `internet` is the folder's internet switch (absent or false = off): a sandboxed command then has no network.
export type ConfineScope = { folder: string; orchestrator: boolean; internet?: boolean };

// The scope for one chat: its folder and the folder's orchestrator switch. The workspace root ("" folder) is
// never confined to a subfolder, so it returns no scope. Callers pass a chat's effective folder (see
// privateFolderFor), so a folderless chat arrives here with its private folder name, not "".
export function scopeFor(folder: string, orchestrator: boolean | undefined, internet?: boolean): ConfineScope | undefined {
	if (!folder) return undefined;
	// The internet key is sent only when on, so the scope of a chat without internet keeps its previous shape.
	return internet === true ? { folder, orchestrator: orchestrator === true, internet: true } : { folder, orchestrator: orchestrator === true };
}

// The private folder of a chat with no folder of its own: `pdw-chat-<id>`, a real folder under /workspace that
// only that chat may touch (it is created on the runner when the chat is applied and deleted with the chat).
// The name fits the plain-folder rules, so the whole existing confinement/sandbox machinery applies unchanged.
// A non-numeric id has no private folder ("").
const PRIVATE_FOLDER_RE = /^pdw-chat-\d+$/;
export function privateFolderFor(id: unknown): string {
	const s = String(id);
	return /^\d+$/.test(s) ? `pdw-chat-${s}` : "";
}
// True for a private folder name. User-chosen folder names matching this are refused (src/chat-folder.ts),
// so a private folder can never collide with, or be taken over by, a real folder.
export function isPrivateFolderName(name: unknown): boolean {
	return typeof name === "string" && PRIVATE_FOLDER_RE.test(name);
}
