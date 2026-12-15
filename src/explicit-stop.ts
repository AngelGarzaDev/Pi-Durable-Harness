// Explicit-stop marker (bug E): set when the user presses Stop, so a kept background-delegate
// report stranded in pi.inbox is not auto-drained (and does not restart the run) on the next view.
// Cleared only after a successful admission (user submit, schedule submit, steer-now resubmit, or
// Deliver now). Stored in settings.json under "explicitStops", keyed by conversation id, clone of
// DelegateSettings (src/delegate/settings.ts). Server-only: the harness never reads it.
import { readSettingsFile, writeSettingsFile } from "./settings.js";

type ExplicitStopsFile = Record<string, true>;

export class ExplicitStopSettings {
	constructor(private readonly dataDir: string) {}
	private all(): ExplicitStopsFile {
		const raw = readSettingsFile(this.dataDir).explicitStops;
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
		const out: ExplicitStopsFile = {};
		for (const [id, value] of Object.entries(raw)) {
			if (value === true) out[id] = true;
		}
		return out;
	}
	/** Re-reads settings.json per call, so a marker set from any socket applies at once. */
	isStopped(id: string | number): boolean {
		return this.all()[String(id)] === true;
	}
	set(id: string | number): void {
		try {
			const data = readSettingsFile(this.dataDir);
			const map = this.all();
			map[String(id)] = true;
			writeSettingsFile(this.dataDir, { ...data, explicitStops: map });
		} catch (error) {
			console.error("explicit stop set failed:", error);
		}
	}
	clear(id: string | number): void {
		try {
			const data = readSettingsFile(this.dataDir);
			const map = this.all();
			delete map[String(id)];
			writeSettingsFile(this.dataDir, { ...data, explicitStops: map });
		} catch (error) {
			console.error("explicit stop clear failed:", error);
		}
	}
	prune(chatIds: Set<string>): void {
		try {
			const data = readSettingsFile(this.dataDir);
			const map = this.all();
			for (const id of chatIds) delete map[String(id)];
			writeSettingsFile(this.dataDir, { ...data, explicitStops: map });
		} catch (error) {
			console.error("explicit stop prune failed:", error);
		}
	}
}
