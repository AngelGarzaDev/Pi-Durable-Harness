// Pure per-chat view metrics (Arch A): counts view builds and sends so the live-chat
// path can be measured before and after optimisation. No I/O and no clock: callers
// pass measured durations in, and snapshotAndReset only divides by the window the
// caller gives it, so every number here is deterministic in tests.

export interface ViewMetricsRow {
	chatId: string;
	views: number;
	viewsPerSec: number;
	avgBytes: number;
	maxBytes: number;
	avgBuildMs: number;
	maxBuildMs: number;
	avgStringifyMs: number;
	entries: number;
}

interface ChatMetrics {
	views: number;
	buildMsSum: number;
	maxBuildMs: number;
	entries: number;
	sentCount: number;
	bytesSum: number;
	maxBytes: number;
	stringifyMsSum: number;
}

function emptyChatMetrics(): ChatMetrics {
	return { views: 0, buildMsSum: 0, maxBuildMs: 0, entries: 0, sentCount: 0, bytesSum: 0, maxBytes: 0, stringifyMsSum: 0 };
}

export class ViewMetrics {
	#chats = new Map<string, ChatMetrics>();

	#for(chatId: string): ChatMetrics {
		let chat = this.#chats.get(chatId);
		if (chat === undefined) this.#chats.set(chatId, (chat = emptyChatMetrics()));
		return chat;
	}

	recordBuild(chatId: string, buildMs: number, entries: number): void {
		const chat = this.#for(chatId);
		chat.views += 1;
		chat.buildMsSum += buildMs;
		if (buildMs > chat.maxBuildMs) chat.maxBuildMs = buildMs;
		chat.entries = entries;
	}

	recordSent(chatId: string, bytes: number, stringifyMs: number): void {
		const chat = this.#for(chatId);
		chat.sentCount += 1;
		chat.bytesSum += bytes;
		if (bytes > chat.maxBytes) chat.maxBytes = bytes;
		chat.stringifyMsSum += stringifyMs;
	}

	// One row per chat with at least one build (views from recordBuild; byte and
	// stringify averages over sent samples, zero when a chat was built but not yet
	// sent in this window). Resets every chat, sent-only ones included.
	snapshotAndReset(windowSeconds: number): ViewMetricsRow[] {
		const rows: ViewMetricsRow[] = [];
		for (const [chatId, chat] of this.#chats) {
			if (chat.views === 0) continue;
			rows.push({
				chatId,
				views: chat.views,
				viewsPerSec: windowSeconds > 0 ? chat.views / windowSeconds : 0,
				avgBytes: chat.sentCount > 0 ? chat.bytesSum / chat.sentCount : 0,
				maxBytes: chat.maxBytes,
				avgBuildMs: chat.buildMsSum / chat.views,
				maxBuildMs: chat.maxBuildMs,
				avgStringifyMs: chat.sentCount > 0 ? chat.stringifyMsSum / chat.sentCount : 0,
				entries: chat.entries,
			});
		}
		this.#chats.clear();
		return rows;
	}
}
