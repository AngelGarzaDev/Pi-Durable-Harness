// Per-chat switch for the billion-context port (folding). On by default for every chat (user decision, 2026-12-05);
// a chat turns it off with { on: false }. Stored in settings.json under "billionContext", keyed by conversation id.
import { readSettingsFile, writeSettingsFile } from "../settings.js";

type BillionContextFile = Record<string, { on?: boolean }>;

export class BillionContextSettings {
	constructor(private readonly dataDir: string) {}
	private all(): BillionContextFile {
		const raw = readSettingsFile(this.dataDir).billionContext;
		return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as BillionContextFile) : {};
	}
	isOn(conversationId: number): boolean {
		return this.all()[String(conversationId)]?.on !== false;
	}
	update(conversationId: number, on: boolean): boolean {
		const data = readSettingsFile(this.dataDir);
		const map = this.all();
		map[String(conversationId)] = { on };
		writeSettingsFile(this.dataDir, { ...data, billionContext: map });
		return on;
	}
}
