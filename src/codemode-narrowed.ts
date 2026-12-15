// Codemode-narrowed marker (Phase 2 guarded restore): set after applySettings successfully
// narrows a conversation's offered tools to the codemode funnel (modelTools array), so a later
// codemode-off apply sends modelTools:null to restore the full set. Codemode-off applies for a
// conversation that was never narrowed omit modelTools instead, preserving tools loaded by
// tool_search. Stored in settings.json under "codemodeNarrowed", keyed by conversation id, clone
// of ExplicitStopSettings (src/explicit-stop.ts). Server-only: the harness never reads it.
import { readSettingsFile, writeSettingsFile } from "./settings.js";

type CodemodeNarrowedFile = Record<string, true>;

export class CodemodeNarrowedSettings {
	constructor(private readonly dataDir: string) {}
	private all(): CodemodeNarrowedFile {
		const raw = readSettingsFile(this.dataDir).codemodeNarrowed;
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
		const out: CodemodeNarrowedFile = {};
		for (const [id, value] of Object.entries(raw)) {
			if (value === true) out[id] = true;
		}
		return out;
	}
	/** Re-reads settings.json per call, so a marker set from any socket applies at once. */
	isNarrowed(id: string | number): boolean {
		return this.all()[String(id)] === true;
	}
	set(id: string | number): void {
		try {
			const data = readSettingsFile(this.dataDir);
			const map = this.all();
			map[String(id)] = true;
			writeSettingsFile(this.dataDir, { ...data, codemodeNarrowed: map });
		} catch (error) {
			console.error("codemode narrowed set failed:", error);
		}
	}
	clear(id: string | number): void {
		try {
			const data = readSettingsFile(this.dataDir);
			const map = this.all();
			delete map[String(id)];
			writeSettingsFile(this.dataDir, { ...data, codemodeNarrowed: map });
		} catch (error) {
			console.error("codemode narrowed clear failed:", error);
		}
	}
	prune(chatIds: Set<string>): void {
		try {
			const data = readSettingsFile(this.dataDir);
			const map = this.all();
			for (const id of chatIds) delete map[String(id)];
			writeSettingsFile(this.dataDir, { ...data, codemodeNarrowed: map });
		} catch (error) {
			console.error("codemode narrowed prune failed:", error);
		}
	}
}
