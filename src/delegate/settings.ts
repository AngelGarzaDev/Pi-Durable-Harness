// Per-chat switch for billion-context delegates (D3). ON by default (owner decision 2026-12-11,
// reversing the original off-by-default opt-in): a chat with no entry gets delegates, and only an
// explicit { on: false } turns it off for that chat. Stored in settings.json under "delegates",
// keyed by conversation id, clone of BillionContextSettings.
import { readSettingsFile, writeSettingsFile } from "../settings.js";

type DelegatesFile = Record<string, { on?: boolean }>;

export class DelegateSettings {
	constructor(private readonly dataDir: string) {}
	private all(): DelegatesFile {
		const raw = readSettingsFile(this.dataDir).delegates;
		return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as DelegatesFile) : {};
	}
	isOn(conversationId: number): boolean {
		return this.all()[String(conversationId)]?.on !== false;
	}
	update(conversationId: number, on: boolean): boolean {
		const data = readSettingsFile(this.dataDir);
		const map = this.all();
		map[String(conversationId)] = { on };
		writeSettingsFile(this.dataDir, { ...data, delegates: map });
		return on;
	}
}
