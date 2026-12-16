// Arch B3b acceptance: the wired settings classes read from the shared chat-state backend
// (migrated from settings.json on first use), and garbage written over settings.json afterwards
// changes nothing — getters serve the sealed backend values, i.e. 0 settings.json reads per view.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatModelSettings } from "../src/chats/chat-model.ts";
import { ThinkingSettings } from "../src/chats/thinking.ts";
import { ReviewSettings } from "../src/agent/review.ts";
import { ExplicitStopSettings } from "../src/chats/explicit-stop.ts";
import { CodemodeNarrowedSettings } from "../src/chats/codemode-narrowed.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";

test("seeded settings.json values are read from the shared backend and survive garbage overwrites of settings.json", () => {
	const dir = mkdtempSync(join(tmpdir(), "chat-state-b3-"));
	writeFileSync(join(dir, "settings.json"), JSON.stringify({
		chatModels: { "1": { provider: "anthropic", modelId: "claude-haiku-5-5" } },
		thinking: { "1": { level: "high" } },
		reviews: { "1": { on: true } },
		explicitStops: { "1": true },
		codemodeNarrowed: { "1": true },
	}));
	try {
		const backend = sharedChatStateBackend(dir);
		const chatModels = new ChatModelSettings(dir, backend);
		const thinking = new ThinkingSettings(dir, backend);
		const reviews = new ReviewSettings(dir, backend);
		const explicitStops = new ExplicitStopSettings(dir, backend);
		const narrowed = new CodemodeNarrowedSettings(dir, backend);
		assert.deepEqual(chatModels.get(1), { provider: "anthropic", modelId: "claude-haiku-5-5" }, "chatModels seeded value");
		assert.equal(thinking.get(1), "high", "thinking seeded value");
		assert.equal(reviews.isOn(1), true, "reviews seeded value");
		assert.equal(explicitStops.isStopped(1), true, "explicitStops seeded value");
		assert.equal(narrowed.isNarrowed(1), true, "codemodeNarrowed seeded value");
		// Overwrite settings.json with garbage bytes on disk: the sealed backend must not notice.
		writeFileSync(join(dir, "settings.json"), Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0xff]));
		assert.deepEqual(chatModels.get(1), { provider: "anthropic", modelId: "claude-haiku-5-5" }, "chatModels still seeded after garbage settings.json");
		assert.equal(thinking.get(1), "high", "thinking still seeded after garbage settings.json");
		assert.equal(reviews.isOn(1), true, "reviews still seeded after garbage settings.json");
		assert.equal(explicitStops.isStopped(1), true, "explicitStops still seeded after garbage settings.json");
		assert.equal(narrowed.isNarrowed(1), true, "codemodeNarrowed still seeded after garbage settings.json");
	} finally {
		closeSharedChatStateBackend(dir);
	}
});
