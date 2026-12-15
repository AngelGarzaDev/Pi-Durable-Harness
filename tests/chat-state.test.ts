// PR1-4 ChatStateStore facade: fields are the injected instances, and forget() replicates today's
// prune exactly \u2014 explicitStops + codemodeNarrowed only, soft-hide retention for the other sections.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatStateStore } from "../src/chat-state.ts";
import { ChatModelSettings } from "../src/chat-model.ts";
import { ThinkingSettings } from "../src/thinking.ts";
import { ReviewSettings } from "../src/review.ts";
import { KeepGoingSettings } from "../src/keep-going-hook.ts";
import { BillionContextSettings } from "../src/billion-context/settings.ts";
import { DelegateSettings } from "../src/delegate/settings.ts";
import { ExplicitStopSettings } from "../src/explicit-stop.ts";
import { CodemodeNarrowedSettings } from "../src/codemode-narrowed.ts";

function makeStore(dir: string) {
	const chatModels = new ChatModelSettings(dir);
	const thinking = new ThinkingSettings(dir);
	const reviews = new ReviewSettings(dir);
	const keepGoing = new KeepGoingSettings(dir);
	const billionContext = new BillionContextSettings(dir);
	const delegates = new DelegateSettings(dir);
	const explicitStops = new ExplicitStopSettings(dir);
	const codemodeNarrowed = new CodemodeNarrowedSettings(dir);
	const chatState = new ChatStateStore(chatModels, thinking, reviews, keepGoing, billionContext, delegates, explicitStops, codemodeNarrowed);
	return { chatModels, thinking, reviews, keepGoing, billionContext, delegates, explicitStops, codemodeNarrowed, chatState };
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

test("forget removes explicitStops + codemodeNarrowed for 1,2 but retains chatModels/thinking/reviews (soft-hide)", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-"));
	const s = makeStore(dir);
	seed(s, [1, 2]);
	s.chatState.forget(new Set(["1", "2"]));
	for (const id of [1, 2]) {
		assert.equal(s.explicitStops.isStopped(String(id)), false, "explicitStops forgotten for " + id);
		assert.equal(s.codemodeNarrowed.isNarrowed(String(id)), false, "codemodeNarrowed forgotten for " + id);
		assert.deepEqual(s.chatModels.get(id), { provider: "anthropic", modelId: "claude-haiku-5-5" }, "chatModels retained for " + id);
		assert.equal(s.thinking.get(id), "high", "thinking retained for " + id);
		assert.equal(s.reviews.isOn(id), true, "reviews retained for " + id);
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
