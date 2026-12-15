import type { ChatModelSettings } from "./chat-model.js";
import type { ThinkingSettings } from "./thinking.js";
import type { ReviewSettings } from "./review.js";
import type { KeepGoingSettings } from "./keep-going-hook.js";
import type { BillionContextSettings } from "./billion-context/settings.js";
import type { DelegateSettings } from "./delegate/settings.js";
import type { ExplicitStopSettings } from "./explicit-stop.js";
import type { CodemodeNarrowedSettings } from "./codemode-narrowed.js";

// Facade over the 8 per-chat settings.json sections (PR1-4). Still settings.json-backed and re-read
// per call through the delegated objects; this store owns no storage of its own.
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
	) {}

	// Soft-hide retention — other sections intentionally NOT pruned on chat delete/folder delete (pinned in tests/chat-model.test.ts).
	forget(chatIds: Set<string>): void {
		this.explicitStops.prune(chatIds);
		this.codemodeNarrowed.prune(chatIds);
	}
}
