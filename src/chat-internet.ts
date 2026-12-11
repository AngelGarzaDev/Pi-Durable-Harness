import { readSettingsFile, writeSettingsFile } from "./settings.js";

// Per-chat internet override, stored under the "chatInternet" key of settings.json (see settings.ts), like
// thinking.ts. No entry means: inherit the chat's folder internet switch (the workspace config the folder
// dialog saves), so a chat follows its folder until the person toggles the globe in the composer. An explicit
// { on } entry wins over the folder for that chat only, until it is toggled back or cleared. The effective
// value only feeds scopeFor's internet flag: it changes sandboxed (non-orchestrator) bash network access,
// exactly like the folder switch; an orchestrator chat is not sandboxed, so its switch changes nothing there.
export type ChatInternet = { on: boolean };
type ChatInternetFile = Record<string, ChatInternet>;

export class ChatInternetSettings {
	constructor(private readonly dataDir: string) {}

	private all(): ChatInternetFile {
		const raw = readSettingsFile(this.dataDir).chatInternet;
		return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as ChatInternetFile) : {};
	}

	// The chat's own override, or null when it inherits its folder's setting.
	get(conversationId: number): boolean | null {
		const entry = this.all()[String(conversationId)];
		return entry && typeof entry.on === "boolean" ? entry.on : null;
	}

	// The internet state a chat runs with: its own override when set, else the folder's switch (off when the
	// folder has none, e.g. a folderless chat's private folder).
	effective(conversationId: number, folderInternet: boolean | undefined): boolean {
		return this.get(conversationId) ?? folderInternet === true;
	}

	// on null clears the override, back to inheriting the folder.
	update(conversationId: number, on: boolean | null): boolean | null {
		const data = readSettingsFile(this.dataDir);
		const map = this.all();
		if (on === null) delete map[String(conversationId)];
		else map[String(conversationId)] = { on };
		writeSettingsFile(this.dataDir, { ...data, chatInternet: map });
		return on;
	}
}
