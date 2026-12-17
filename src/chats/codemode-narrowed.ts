// Codemode-narrowed marker (Phase 2 guarded restore): set after applySettings successfully
// narrows a conversation's offered tools to the codemode funnel (modelTools array), so a later
// codemode-off apply sends modelTools:null to restore the full set. Codemode-off applies for a
// conversation that was never narrowed omit modelTools instead, preserving tools loaded by
// tool_search. Stored in the chat-state backend under "codemodeNarrowed" (migrated from the
// settings.json section by chat-state-migration.ts), keyed by conversation id, clone of
// ExplicitStopSettings (src/chats/explicit-stop.ts). Server-only: the harness never reads it.
import type { ChatStateBackend } from "./chat-state-db.js";
import { sharedChatStateBackend } from "./chat-state-shared.js";

type CodemodeNarrowedFile = Record<string, true>;

export class CodemodeNarrowedSettings {
	constructor(
		private readonly dataDir: string,
		private backend?: ChatStateBackend,
	) {}

	private resolveBackend(): ChatStateBackend {
		this.backend ??= sharedChatStateBackend(this.dataDir);
		return this.backend;
	}

	private all(): CodemodeNarrowedFile {
		const out: CodemodeNarrowedFile = {};
		for (const [id, value] of this.resolveBackend().loadKind("codemodeNarrowed")) {
			if (value === true) out[id] = true;
		}
		return out;
	}
	/** Reads the chat-state backend per call, so a marker set from any socket applies at once. */
	isNarrowed(id: string | number): boolean {
		return this.all()[String(id)] === true;
	}
	set(id: string | number): void {
		try {
			this.resolveBackend().put("codemodeNarrowed", String(id), true);
		} catch (error) {
			console.error("codemode narrowed set failed:", error);
		}
	}
	clear(id: string | number): void {
		try {
			this.resolveBackend().put("codemodeNarrowed", String(id), null);
		} catch (error) {
			console.error("codemode narrowed clear failed:", error);
		}
	}
	prune(chatIds: Set<string>): void {
		try {
			const backend = this.resolveBackend();
			for (const id of chatIds) backend.put("codemodeNarrowed", String(id), null);
		} catch (error) {
			console.error("codemode narrowed prune failed:", error);
		}
	}
}
