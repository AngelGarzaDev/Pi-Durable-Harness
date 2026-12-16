// Last open chat restore (public/last-chat.js): parse the saved id and decide, on the first chat
// list after a load, whether to reopen it. Wiring (save on open, restore on chats, PUBLIC_FILES)
// is asserted here too and the served check runs in tests/static-files.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error browser module, plain JS
import { LAST_CHAT_KEY, parseLastChatId, lastChatDecision } from "../public/last-chat.js";

const chats = [{ id: 1 }, { id: 2 }, { id: 3 }]; // 1 is the main chat in these cases

test("parse: a saved numeric id is read as a number", () => {
	assert.equal(parseLastChatId("42"), 42);
	assert.equal(parseLastChatId(" 7 "), 7);
	assert.equal(parseLastChatId(5), 5);
});

test("parse: missing or malformed saved values give no saved chat", () => {
	for (const raw of [null, undefined, "", "   ", "abc", "1.5", "-3", "12a", "1e3", "99999999999999999999"]) {
		assert.equal(parseLastChatId(raw), null, String(raw));
	}
});

test("decision: no saved chat means do nothing", () => {
	assert.deepEqual(lastChatDecision(null, 1, 1, chats), { action: "none" });
	assert.deepEqual(lastChatDecision(undefined, null, 1, chats), { action: "none" });
});

test("decision: saved chat still in the list is reopened from the auto-opened main chat", () => {
	assert.deepEqual(lastChatDecision(3, 1, 1, chats), { action: "open", id: 3 });
	assert.deepEqual(lastChatDecision(3, null, 1, chats), { action: "open", id: 3 });
});

test("decision: saved chat is the main chat and already open just stays saved", () => {
	assert.deepEqual(lastChatDecision(1, 1, 1, chats), { action: "save-open" });
});

test("decision: saved chat deleted or hidden since (absent from the list) is forgotten, no reopen", () => {
	assert.deepEqual(lastChatDecision(99, 1, 1, chats), { action: "forget" });
	assert.deepEqual(lastChatDecision(3, 1, 1, []), { action: "forget" });
	assert.deepEqual(lastChatDecision(3, 1, 1, undefined), { action: "forget" });
});

test("decision: a chat the person opened before the list arrived wins over the restore", () => {
	assert.deepEqual(lastChatDecision(3, 2, 1, chats), { action: "save-open" });
	// Even when the saved chat has since been deleted: their open chat is the one to remember.
	assert.deepEqual(lastChatDecision(99, 2, 1, chats), { action: "save-open" });
});

test("decision: ids compare across number/string shapes (localStorage stores strings)", () => {
	assert.deepEqual(lastChatDecision("3", "1", "1", chats), { action: "open", id: "3" });
	assert.deepEqual(lastChatDecision(3, 3, 1, chats), { action: "save-open" });
});

test("wiring: app.js saves on open, restores on the first chats, and the helper is served", () => {
	const root = join(import.meta.dirname, "..");
	const js = readFileSync(join(root, "public/app.js"), "utf8");
	const server = readFileSync(join(root, "src/server.ts"), "utf8");
	assert.equal(LAST_CHAT_KEY, "pdw-last-chat");
	assert.match(js, /from "\.\/last-chat\.js"/);
	assert.match(js, /if \(!appState.restorePending\) saveLastChat\(appState.openId\)/, "the server auto-open of main must not clobber the saved chat before restore");
	assert.match(js, /lastChatDecision\(appState.pendingRestoreId, appState.openId, msg\.mainId, msg\.chats\)/);
	assert.match(js, /decision\.action === "open"/);
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
});
