// V0-3 spoken-reply rule: marker helpers, unconditional SPOKEN_RULE in the harness
// instructions (byte-identical prompt), spoken chat.submit saving the [Voice] marker
// (and titles never showing it), and the UI never showing the marker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { Conversation } from "@earendil-works/pi-durable";
import type { AppContext } from "../src/app-context.ts";
import { applySettings, modelInfo } from "../src/agent/harness.ts";
import { composeInstructions } from "../src/chats/chat-instructions.js";
import { defaultSettings } from "../src/chats/settings.ts";
import { closeSharedChatStateBackend } from "../src/chats/chat-state-shared.ts";
import { hasVoiceMarker, SPOKEN_RULE, stripVoiceMarker, VOICE_MARKER, withVoiceMarker } from "../src/voice/spoken-rule.js";
import { handleSubmit } from "../src/ws/handlers-chat.ts";
import type { WsSession } from "../src/ws/session.ts";
import { stripVoiceMarker as stripVoiceMarkerUi } from "../public/views/spoken-view.js";

test("spoken-rule: marker helpers round-trip and only match a leading marker line", () => {
	assert.equal(VOICE_MARKER, "[Voice]\n");
	assert.equal(withVoiceMarker("hello"), "[Voice]\nhello");
	assert.equal(withVoiceMarker("[Voice]\nhello"), "[Voice]\nhello", "never double-marked");
	assert.equal(hasVoiceMarker("[Voice]\nhello"), true);
	assert.equal(hasVoiceMarker("hello"), false);
	assert.equal(hasVoiceMarker("[Voice] hello"), false, "marker without the newline is not the marker");
	assert.equal(stripVoiceMarker("[Voice]\nhello"), "hello");
	assert.equal(stripVoiceMarker("hello"), "hello");
	assert.equal(stripVoiceMarker("say [Voice]\nhello"), "say [Voice]\nhello", "a mid-text marker is user text, kept");
});

test("spoken-rule: SPOKEN_RULE states the spoken-reply contract in one paragraph", () => {
	assert.ok(!SPOKEN_RULE.includes("\n"), "one paragraph");
	assert.match(SPOKEN_RULE, /\[Voice\]/);
	assert.match(SPOKEN_RULE, /one short sentence before any tool call/);
	assert.match(SPOKEN_RULE, /one to three short sentences/);
	assert.match(SPOKEN_RULE, /Never read the `\[Voice\]` marker itself aloud/);
});

test("spoken-rule: harness instructions are byte-identical with and without a prior spoken message", async () => {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	models.setProvider(anthropicProvider());
	const info = modelInfo(models, "claude-haiku-5-5");
	assert.ok(info, "claude-haiku-5-5 is in the anthropic catalogue");
	const s = defaultSettings(info, info.id);
	const captured: { instructions?: string }[] = [];
	const conversation = {
		id: 7,
		configure: async (cfg: { instructions?: string }) => {
			captured.push(cfg);
		},
	} as unknown as Conversation;
	await applySettings(conversation, models, s, {});
	await applySettings(conversation, models, s, {});
	assert.equal(captured.length, 2);
	assert.equal(captured[0].instructions, captured[1].instructions, "the same instructions every time — nothing voice-conditional");
	assert.equal(
		captured[0].instructions,
		`${composeInstructions(undefined, undefined)}\n\n${SPOKEN_RULE}`,
		"base instructions plus the unconditional SPOKEN_RULE paragraph",
	);
});

/** Runs one chat.submit through handleSubmit with fakes (ws-handler-replies pattern); returns the submitted content and titles. */
async function submitOnce(msg: { type: "chat.submit"; content: string; spoken?: true }): Promise<{ content: string; titles: Record<string, string> }> {
	const dir = mkdtempSync(join(tmpdir(), "pdw-spoken-"));
	try {
		const submitted: { content?: string }[] = [];
		const titles: Record<string, string> = {};
		const ctx = {
			config: { dataDir: dir },
			folderRules: { refresh: async () => ({ changed: false }) },
			explicitStops: { clear: () => {} },
			watchTurnLimit: () => {},
			titles,
		} as unknown as AppContext;
		const socket = {
			active: {
				id: 7,
				submit: async (payload: { content?: string }) => {
					submitted.push(payload);
					return 1;
				},
			},
			folderOf: () => "work",
			applyChat: async () => {},
			chatList: async () => ({ type: "chats", chats: [], granted: [], pinned: [], mainId: 7, attention: {} }),
			stampActivity: () => {},
			send: () => {},
		} as unknown as WsSession;
		await handleSubmit(ctx, socket, msg);
		assert.equal(submitted.length, 1, "submitted exactly once");
		return { content: submitted[0].content ?? "", titles };
	} finally {
		closeSharedChatStateBackend(dir);
		rmSync(dir, { recursive: true, force: true });
	}
}

test("spoken-rule: a spoken submit saves the marker; a typed submit does not; titles never show it", async () => {
	const spoken = await submitOnce({ type: "chat.submit", content: "hello there", spoken: true });
	assert.equal(spoken.content, "[Voice]\nhello there", "the saved user entry carries the marker line");
	assert.equal(spoken.titles["7"], "hello there", "the chat title is built from the stripped text");
	const typed = await submitOnce({ type: "chat.submit", content: "hello there" });
	assert.equal(typed.content, "hello there", "typed text is saved as-is");
	assert.equal(typed.titles["7"], "hello there");
});

test("spoken-rule: the UI strip removes the marker and items() applies it to user text", () => {
	assert.equal(stripVoiceMarkerUi("[Voice]\nhello"), "hello");
	assert.equal(stripVoiceMarkerUi("hello"), "hello");
	assert.equal(stripVoiceMarkerUi(undefined), undefined, "non-strings pass through untouched");
	const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
	assert.match(appJs, /from "\.\/views\/spoken-view\.js"/, "app.js imports the spoken-view strip");
	assert.match(appJs, /text: stripVoiceMarker\(blockText\(msg\.content\)\)/, "the items() user branch strips the marker before display");
});
