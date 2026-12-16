import type { ChatModelSettings } from "./chat-model.js";
import type { ThinkingSettings } from "./thinking.js";
import type { ReviewSettings } from "../agent/review.js";
import type { KeepGoingSettings } from "../agent/keep-going-hook.js";
import type { BillionContextSettings } from "../extensions/billion-context/settings.js";
import type { DelegateSettings } from "../extensions/delegate/settings.js";
import type { ExplicitStopSettings } from "./explicit-stop.js";
import type { CodemodeNarrowedSettings } from "./codemode-narrowed.js";
import type { ChatStateBackend } from "./chat-state-db.js";

// Facade over the 8 per-chat settings sections (PR1-4), backend-backed since Arch B3
// through the delegated objects; this store owns no storage of its own except the
// backend handle forget() uses to drop a deleted chat's rows (Arch B5b).
export class ChatStateStore {
	constructor(
		public readonly chatModels: ChatModelSettings,
		public readonly thinking: ThinkingSettings,
		public readonly reviews: ReviewSettings,
		public readonly keepGoing: KeepGoingSettings,
		public readonly billionContext: BillionContextSettings,
		public readonly delegates: DelegateSettings,
		public readonly explicitStops: ExplicitStopSettings,
		public readonly codemodeNarrowed: CodemodeNarrowedSettings,
		public readonly backend: ChatStateBackend,
	) {}

	// Widened forget (Arch B5b): drops every kind's rows for the ids EXCEPT hiddenChats
	// tombstones (excluded in deleteChat itself), subagentParents by key only (child rows
	// survive a parent delete), voiceChats by value. Fail-open: a backend failure is logged
	// and swallowed so pruneChatMapsFor never fails a delete.
	forget(chatIds: Set<string>): void {
		if (chatIds.size === 0) return;
		try {
			this.backend.deleteChat(chatIds);
		} catch (error) {
			console.error("chat state forget failed:", error);
		}
	}
}
