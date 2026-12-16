// Bug E explicit-stop marker: persisted in the chat-state backend under "explicitStops" (clone
// of the DelegateSettings store), read via the backend per call, and set/clear/prune never throw.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExplicitStopSettings } from "../src/chats/explicit-stop.ts";
import { chatStateDbPath, openChatStateBackend } from "../src/chats/chat-state-db.ts";

const saved = (dir: string) => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as Record<string, any>;

function backendRows(dir: string): Record<string, any> {
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		return Object.fromEntries(backend.loadKind("explicitStops")) as Record<string, any>;
	} finally {
		backend.close();
	}
}

test("a set marker persists across a fresh instance; other chats are unaffected", () => {
	const dir = mkdtempSync(join(tmpdir(), "explicit-stop-"));
	const stops = new ExplicitStopSettings(dir);
	assert.equal(stops.isStopped("7"), false, "no entry = not stopped");
	stops.set("7");
	assert.equal(stops.isStopped("7"), true);
	assert.equal(stops.isStopped("8"), false, "an unmentioned chat is not stopped");
	// Persistence: a fresh instance on the same data dir still sees it.
	assert.equal(new ExplicitStopSettings(dir).isStopped("7"), true);
	// B3b flip: explicitStops persist as per-key SQLite backend rows now, not in settings.json, so assert the backend rows directly (equal strength: the exact map).
	assert.deepEqual(backendRows(dir), { "7": true });
});

test("numeric and string ids are the same chat (server passes ConversationId, prune passes strings)", () => {
	const dir = mkdtempSync(join(tmpdir(), "explicit-stop-"));
	const stops = new ExplicitStopSettings(dir);
	stops.set(7);
	assert.equal(stops.isStopped("7"), true);
	assert.equal(stops.isStopped(7), true);
	stops.clear("7");
	assert.equal(stops.isStopped(7), false);
});

test("clear removes only that chat's marker and keeps the others", () => {
	const dir = mkdtempSync(join(tmpdir(), "explicit-stop-"));
	const stops = new ExplicitStopSettings(dir);
	stops.set("1");
	stops.set("2");
	stops.clear("1");
	assert.equal(stops.isStopped("1"), false);
	assert.equal(stops.isStopped("2"), true, "the other chat's marker survives");
	// B3b flip: explicitStops persist as per-key SQLite backend rows now, not in settings.json, so assert the backend rows directly (equal strength: the exact map).
	assert.deepEqual(backendRows(dir), { "2": true });
	stops.clear("2");
	assert.equal(new ExplicitStopSettings(dir).isStopped("2"), false);
	stops.set("2");
	assert.equal(stops.isStopped("2"), true, "a cleared chat can be stopped again");
});

test("set/clear keep other settings.json keys", () => {
	const dir = mkdtempSync(join(tmpdir(), "explicit-stop-"));
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ keepGoing: { "3": { on: true } }, modelId: "some-model" }));
	const stops = new ExplicitStopSettings(dir);
	stops.set("3");
	stops.clear("9");
	stops.set("4");
	const after = saved(dir);
	assert.deepEqual(after.keepGoing, { "3": { on: true } }, "unrelated keys are preserved");
	assert.equal(after.modelId, "some-model");
	// B3b flip: explicitStops persist as per-key SQLite backend rows now, not in settings.json, so assert the backend rows directly (equal strength: the exact map).
	assert.deepEqual(backendRows(dir), { "3": true, "4": true });
});

test("missing or garbage settings.json reads as not stopped and never throws", () => {
	const dir = mkdtempSync(join(tmpdir(), "explicit-stop-"));
	const stops = new ExplicitStopSettings(dir);
	assert.equal(stops.isStopped("1"), false, "missing file = not stopped");
	for (const junk of ["not json{", "[]", '"text"', "42", JSON.stringify({ explicitStops: "junk" }), JSON.stringify({ explicitStops: [1] }), JSON.stringify({ explicitStops: { "1": "yes", "2": 1 } })]) {
		writeFileSync(join(dir, "settings.json"), junk);
		assert.equal(stops.isStopped("1"), false, `garbage ${junk} = not stopped`);
		assert.equal(stops.isStopped("2"), false, "only an exact true counts");
	}
	// Setting onto a garbage file recovers instead of throwing.
	writeFileSync(join(dir, "settings.json"), "not json{");
	assert.doesNotThrow(() => stops.set("5"));
	assert.equal(stops.isStopped("5"), true);
	assert.doesNotThrow(() => stops.clear("5"));
	assert.equal(stops.isStopped("5"), false);
});

test("prune drops only the given ids", () => {
	const dir = mkdtempSync(join(tmpdir(), "explicit-stop-"));
	const stops = new ExplicitStopSettings(dir);
	stops.set("1");
	stops.set("2");
	stops.set("3");
	stops.prune(new Set(["1", "3"]));
	assert.equal(stops.isStopped("1"), false);
	assert.equal(stops.isStopped("2"), true, "an unlisted chat keeps its marker");
	assert.equal(stops.isStopped("3"), false);
	// B3b flip: explicitStops persist as per-key SQLite backend rows now, not in settings.json, so assert the backend rows directly (equal strength: the exact map).
	assert.deepEqual(backendRows(dir), { "2": true });
	stops.prune(new Set());
	assert.equal(stops.isStopped("2"), true, "pruning an empty set changes nothing");
});

test("set/clear/prune on an unwritable data dir never throw", () => {
	const root = mkdtempSync(join(tmpdir(), "explicit-stop-"));
	const blocker = join(root, "blocker");
	writeFileSync(blocker, "a regular file, not a directory");
	// The chat-state DB lives under a regular file: the backend cannot open there.
	const stops = new ExplicitStopSettings(join(blocker, "data"));
	// B3b flip (fail-fast Q3): getters no longer swallow backend open failures, so this assert expects the throw instead of false; only the setters below still swallow+log.
	assert.throws(() => stops.isStopped("1"), Error, "getter fails fast on an unwritable data dir (Q3)");
	assert.doesNotThrow(() => stops.set("1"), "set swallows the write failure");
	assert.doesNotThrow(() => stops.clear("1"), "clear swallows the write failure");
	assert.doesNotThrow(() => stops.prune(new Set(["1"])), "prune swallows the write failure");
	// B3b flip (fail-fast Q3): the getter still throws — nothing was persisted, and getters do not swallow backend errors.
	assert.throws(() => stops.isStopped("1"), Error, "getter still fails fast: nothing could be persisted");
});
