// Per-chat switch for billion-context delegates (D3). OFF by default (owner decision m00159):
// a delegate call costs a full child run on top of the parent's, so chats opt in explicitly.
// Stored in settings.json under "delegates", keyed by conversation id, clone of BillionContextSettings.
import { readSettingsFile, writeSettingsFile } from "../settings.js";

type DelegatesFile = Record<string, { on?: boolean }>;

export class DelegateSettings {
	constructor(private readonly dataDir: string) {}
	private all(): DelegatesFile {
		const raw = readSettingsFile(this.dataDir).delegates;
		return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as DelegatesFile) : {};
	}
	isOn(conversationId: number): boolean {
		return this.all()[String(conversationId)]?.on === true;
	}
	update(conversationId: number, on: boolean): boolean {
		const data = readSettingsFile(this.dataDir);
		const map = this.all();
		map[String(conversationId)] = { on };
		writeSettingsFile(this.dataDir, { ...data, delegates: map });
		return on;
	}
}
