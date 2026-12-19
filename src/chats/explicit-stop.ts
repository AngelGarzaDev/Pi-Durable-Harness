// Explicit-stop marker (bug E): set when the user presses Stop, so a kept background-delegate
// report stranded in pi.inbox is not auto-drained (and does not restart the run) on the next view.
// Cleared only after a successful admission (user submit, schedule submit, steer-now resubmit, or
// Deliver now). Stored in the chat-state backend under "explicitStops" (migrated from the
// settings.json section by chat-state-migration.ts), keyed by conversation id, clone of
// DelegateSettings (src/delegate/settings.ts). The harness delegate reporter reads it
// (via HarnessSettings.explicitStops) to park reports into stopped parents; the drain gates stay server-side.
import type { ChatStateBackend } from "./chat-state-db.js";
import { sharedChatStateBackend } from "./chat-state-shared.js";

type ExplicitStopsFile = Record<string, true>;

export class ExplicitStopSettings {
	constructor(
		private readonly dataDir: string,
		private backend?: ChatStateBackend,
	) {}

	private resolveBackend(): ChatStateBackend {
		this.backend ??= sharedChatStateBackend(this.dataDir);
		return this.backend;
	}

	private all(): ExplicitStopsFile {
		const out: ExplicitStopsFile = {};
		for (const [id, value] of this.resolveBackend().loadKind("explicitStops")) {
			if (value === true) out[id] = true;
		}
		return out;
	}
	/** Reads the chat-state backend per call, so a marker set from any socket applies at once. */
	isStopped(id: string | number): boolean {
		return this.all()[String(id)] === true;
	}
	set(id: string | number): void {
		try {
			this.resolveBackend().put("explicitStops", String(id), true);
		} catch (error) {
			console.error("explicit stop set failed:", error);
		}
	}
	clear(id: string | number): void {
		try {
			this.resolveBackend().put("explicitStops", String(id), null);
		} catch (error) {
			console.error("explicit stop clear failed:", error);
		}
	}
	prune(chatIds: Set<string>): void {
		try {
			const backend = this.resolveBackend();
			for (const id of chatIds) backend.put("explicitStops", String(id), null);
		} catch (error) {
			console.error("explicit stop prune failed:", error);
		}
	}
}
