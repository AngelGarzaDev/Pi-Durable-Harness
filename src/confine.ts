// Per-chat confinement, as the app sends it to the runner (see runner/confine.ts for the enforcement).
// A chat in folder F may only touch /workspace/F. A folder with the "orchestrator" switch on may touch the whole
// workspace. The runner refuses anything else.
// `internet` is the folder's internet switch (absent or false = off): a sandboxed command then has no network.
export type ConfineScope = { folder: string; orchestrator: boolean; internet?: boolean };

// The scope for one chat: its folder and the folder's orchestrator switch. The workspace root ("" folder) is
// never confined to a subfolder, so it returns no scope and keeps the workspace-wide behaviour.
export function scopeFor(folder: string, orchestrator: boolean | undefined, internet?: boolean): ConfineScope | undefined {
	if (!folder) return undefined;
	// The internet key is sent only when on, so the scope of a chat without internet keeps its previous shape.
	return internet === true ? { folder, orchestrator: orchestrator === true, internet: true } : { folder, orchestrator: orchestrator === true };
}
