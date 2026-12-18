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

	// Fork copy (PLAN fork-per-chat-settings F2): a fork is a branch of the same chat, so it
	// inherits the parent's per-chat configuration rows — reviews, thinking, keepGoing,
	// billionContext (whole config incl. protection fields), delegates, and the codemode
	// narrowed marker if set (a forked conversation may carry the parent's narrowed toolset;
	// a spurious marker at fork creation is harmless because applyChat runs before any
	// tool_search-loaded tools exist on the fork). Rows are copied RAW via the backend
	// (loadKind/put clone), so a parent with no row writes no row on the fork (no
	// default-materializing spurious writes) and no object is aliased between chats.
	// chatModels/chatInstructions/chatFolders are copied by the fork handler itself;
	// explicitStops is deliberately NOT copied (transient marker for the parent's run —
	// delegate-child precedent in server.ts copies only the narrowed marker).
	// Fail-open like forget(): the fork already exists by copy time, so a backend failure
	// is logged and swallowed rather than reporting the fork as failed. The loop runs in
	// one backend transaction, so a mid-copy failure rolls back to all-or-none instead of
	// leaving a partially-inheriting fork.
	copyForkSettings(fromId: string | number, toId: string | number): void {
		try {
			this.backend.transaction(() => {
				for (const kind of ["reviews", "thinking", "keepGoing", "billionContext", "delegates", "codemodeNarrowed"] as const) {
					const raw = this.backend.loadKind(kind).get(String(fromId));
					if (raw !== undefined) this.backend.put(kind, String(toId), raw);
				}
			});
		} catch (error) {
			console.error("chat state fork copy failed:", error);
		}
	}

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
