// PR1-4 ChatStateStore facade: fields are the injected instances. Arch B5b: forget() widens
// to backend.deleteChat (every kind except the hiddenChats tombstone) - see the B5b flip below.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatStateStore } from "../src/chats/chat-state.ts";
import { ChatModelSettings } from "../src/chats/chat-model.ts";
import { ThinkingSettings } from "../src/chats/thinking.ts";
import { ReviewSettings } from "../src/agent/review.ts";
import { KeepGoingSettings } from "../src/agent/keep-going-hook.ts";
import { BillionContextSettings } from "../src/extensions/billion-context/settings.ts";
import { DelegateSettings } from "../src/extensions/delegate/settings.ts";
import { ExplicitStopSettings } from "../src/chats/explicit-stop.ts";
import { CodemodeNarrowedSettings } from "../src/chats/codemode-narrowed.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";

function makeStore(dir: string) {
	// One shared backend instance passed explicitly to all 8 classes AND the store (9th arg).
	const backend = sharedChatStateBackend(dir);
	const chatModels = new ChatModelSettings(dir, backend);
	const thinking = new ThinkingSettings(dir, backend);
	const reviews = new ReviewSettings(dir, backend);
	const keepGoing = new KeepGoingSettings(dir, backend);
	const billionContext = new BillionContextSettings(dir, backend);
	const delegates = new DelegateSettings(dir, backend);
	const explicitStops = new ExplicitStopSettings(dir, backend);
	const codemodeNarrowed = new CodemodeNarrowedSettings(dir, backend);
	const chatState = new ChatStateStore(chatModels, thinking, reviews, keepGoing, billionContext, delegates, explicitStops, codemodeNarrowed, backend);
	return { chatModels, thinking, reviews, keepGoing, billionContext, delegates, explicitStops, codemodeNarrowed, backend, chatState };
}

function seed(s: ReturnType<typeof makeStore>, ids: number[]): void {
	for (const id of ids) {
		s.chatModels.update(id, { provider: "anthropic", modelId: "claude-haiku-5-5" });
		s.thinking.update(id, "high");
		s.reviews.update(id, { on: true });
		s.explicitStops.set(String(id));
		s.codemodeNarrowed.set(String(id));
	}
}

test("facade fields are exactly the injected instances", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-"));
	const s = makeStore(dir);
	assert.equal(s.chatState.chatModels, s.chatModels);
	assert.equal(s.chatState.thinking, s.thinking);
	assert.equal(s.chatState.reviews, s.reviews);
	assert.equal(s.chatState.keepGoing, s.keepGoing);
	assert.equal(s.chatState.billionContext, s.billionContext);
	assert.equal(s.chatState.delegates, s.delegates);
	assert.equal(s.chatState.explicitStops, s.explicitStops);
	assert.equal(s.chatState.codemodeNarrowed, s.codemodeNarrowed);
});

test("B5b flip: forget widens to backend.deleteChat - seeded rows for 1 gone from every kind except hiddenChats, 2 retained", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-"));
	const s = makeStore(dir);
	try {
		// Seed chats "1" and "2" across all 16 kinds: class APIs where natural, backend.put for the rest.
		seed(s, [1, 2]); // chatModels, thinking, reviews, explicitStops, codemodeNarrowed
		for (const id of [1, 2]) {
			s.keepGoing.update(id, { on: true });
			s.billionContext.update(id, true);
			s.delegates.update(id, true);
			s.delegates.recordBudget(String(id), { agent: "researcher", startedAt: 0, deadline: 600000, maxTurns: 50, continuations: 0 });
		}
		s.backend.put("titles", "1", "Title 1");
		s.backend.put("titles", "2", "Title 2");
		s.backend.put("chatInstructions", "1", "Instructions 1");
		s.backend.put("chatInstructions", "2", "Instructions 2");
		s.backend.put("hiddenChats", "1", true);
		s.backend.put("hiddenChats", "2", true);
		s.backend.put("chatActivity", "1", 111);
		s.backend.put("chatActivity", "2", 222);
		s.backend.put("chatFolders", "1", "folderA");
		s.backend.put("chatFolders", "2", "folderB");
		s.backend.put("voiceChats", "folderF", "1");
		s.backend.put("voiceChats", "folderG", "2");
		s.backend.put("subagentParents", "1", { role: "researcher", parentId: "9" });
		s.backend.put("subagentParents", "2", { role: "researcher", parentId: "9" });
		s.backend.put("subagentParents", "3", { role: "researcher", parentId: "1" });
		s.chatState.forget(new Set(["1"]));
		// B5b flip: chatModels/thinking/reviews (and every other direct kind) were retained under
		// soft-hide before B5b; the widened forget now drops "1" from every kind except hiddenChats.
		const directKinds = ["chatModels", "thinking", "reviews", "keepGoing", "billionContext", "delegates", "delegateBudgets", "explicitStops", "codemodeNarrowed", "titles", "chatInstructions", "chatActivity", "chatFolders", "subagentParents"] as const;
		for (const kind of directKinds) {
			assert.equal(s.backend.loadKind(kind).has("1"), false, "B5b flip: " + kind + " forgets 1");
			assert.equal(s.backend.loadKind(kind).has("2"), true, kind + " retains 2");
		}
		// B5b flip: the hiddenChats tombstone is the sole exception (excluded in deleteChat).
		assert.deepEqual(s.backend.loadKind("hiddenChats"), new Map([["1", true], ["2", true]]), "B5b flip: hiddenChats tombstones for 1 and 2 retained");
		// voiceChats by value: folderF held chat 1, folderG holds chat 2.
		assert.equal(s.backend.loadKind("voiceChats").has("folderF"), false, "voiceChats folderF (chat 1) gone");
		assert.equal(s.backend.loadKind("voiceChats").get("folderG"), "2", "voiceChats folderG (chat 2) present");
		// subagentParents by key only: key "1" gone, key "3" (child of 1) survives the parent delete.
		assert.equal(s.backend.loadKind("subagentParents").has("1"), false, "subagentParents key 1 gone");
		assert.deepEqual(s.backend.loadKind("subagentParents").get("3"), { role: "researcher", parentId: "1" }, "subagentParents key 3 (child of 1) retained");
		// Idempotent second forget and empty-set forget are no-ops.
		assert.doesNotThrow(() => s.chatState.forget(new Set(["1"])), "second forget(1) is idempotent");
		s.chatState.forget(new Set());
		assert.equal(s.backend.loadKind("chatModels").has("2"), true, "chatModels retains 2 after repeat/empty forget");
		assert.deepEqual(s.backend.loadKind("hiddenChats"), new Map([["1", true], ["2", true]]), "hiddenChats still retained after repeat/empty forget");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("forget with an empty set is a no-op", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-"));
	const s = makeStore(dir);
	seed(s, [1]);
	s.chatState.forget(new Set());
	assert.equal(s.explicitStops.isStopped("1"), true);
	assert.equal(s.codemodeNarrowed.isNarrowed("1"), true);
});

test("forget tolerates ids that are not present", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-"));
	const s = makeStore(dir);
	seed(s, [1]);
	assert.doesNotThrow(() => s.chatState.forget(new Set(["999"])));
	assert.equal(s.explicitStops.isStopped("1"), true, "an unlisted chat keeps its marker");
	assert.equal(s.codemodeNarrowed.isNarrowed("1"), true);
});
