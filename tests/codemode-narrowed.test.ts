// Phase 2 codemode-narrowed marker: persisted in the chat-state backend under "codemodeNarrowed"
// (clone of the ExplicitStopSettings store in tests/explicit-stop.test.ts), read via the backend
// per call, and set/clear/prune never throw. Guards the modelTools:null restore in applySettings.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodemodeNarrowedSettings } from "../src/chats/codemode-narrowed.ts";
import { chatStateDbPath, openChatStateBackend } from "../src/chats/chat-state-db.ts";

const saved = (dir: string) => JSON.parse(readFileSync(join(dir, "settings.json"), "utf8")) as Record<string, any>;

function backendRows(dir: string): Record<string, any> {
	const backend = openChatStateBackend(chatStateDbPath(dir));
	try {
		return Object.fromEntries(backend.loadKind("codemodeNarrowed")) as Record<string, any>;
	} finally {
		backend.close();
	}
}

test("a set marker persists across a fresh instance; other chats are unaffected", () => {
	const dir = mkdtempSync(join(tmpdir(), "codemode-narrowed-"));
	const narrowed = new CodemodeNarrowedSettings(dir);
	assert.equal(narrowed.isNarrowed("7"), false, "no entry = not narrowed");
	narrowed.set("7");
	assert.equal(narrowed.isNarrowed("7"), true);
	assert.equal(narrowed.isNarrowed("8"), false, "an unmentioned chat is not narrowed");
	// Persistence: a fresh instance on the same data dir still sees it.
	assert.equal(new CodemodeNarrowedSettings(dir).isNarrowed("7"), true);
	// B3b flip: codemodeNarrowed persists as per-key SQLite backend rows now, not in settings.json, so assert the backend rows directly (equal strength: the exact map).
	assert.deepEqual(backendRows(dir), { "7": true });
});

test("numeric and string ids are the same chat (server passes String(id), prune passes strings)", () => {
	const dir = mkdtempSync(join(tmpdir(), "codemode-narrowed-"));
	const narrowed = new CodemodeNarrowedSettings(dir);
	narrowed.set(7);
	assert.equal(narrowed.isNarrowed("7"), true);
	assert.equal(narrowed.isNarrowed(7), true);
	narrowed.clear("7");
	assert.equal(narrowed.isNarrowed(7), false);
});

test("clear removes only that chat's marker and keeps the others", () => {
	const dir = mkdtempSync(join(tmpdir(), "codemode-narrowed-"));
	const narrowed = new CodemodeNarrowedSettings(dir);
	narrowed.set("1");
	narrowed.set("2");
	narrowed.clear("1");
	assert.equal(narrowed.isNarrowed("1"), false);
	assert.equal(narrowed.isNarrowed("2"), true, "the other chat's marker survives");
	// B3b flip: codemodeNarrowed persists as per-key SQLite backend rows now, not in settings.json, so assert the backend rows directly (equal strength: the exact map).
	assert.deepEqual(backendRows(dir), { "2": true });
	narrowed.clear("2");
	assert.equal(new CodemodeNarrowedSettings(dir).isNarrowed("2"), false);
	narrowed.set("2");
	assert.equal(narrowed.isNarrowed("2"), true, "a cleared chat can be narrowed again");
});

test("set/clear keep other settings.json keys, including explicitStops", () => {
	const dir = mkdtempSync(join(tmpdir(), "codemode-narrowed-"));
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ keepGoing: { "3": { on: true } }, explicitStops: { "9": true }, modelId: "some-model" }));
	const narrowed = new CodemodeNarrowedSettings(dir);
	narrowed.set("3");
	narrowed.clear("9");
	narrowed.set("4");
	const after = saved(dir);
	assert.deepEqual(after.keepGoing, { "3": { on: true } }, "unrelated keys are preserved");
	assert.deepEqual(after.explicitStops, { "9": true }, "explicitStops is preserved untouched");
	assert.equal(after.modelId, "some-model");
	// B3b flip: codemodeNarrowed persists as per-key SQLite backend rows now, not in settings.json, so assert the backend rows directly (equal strength: the exact map).
	assert.deepEqual(backendRows(dir), { "3": true, "4": true });
});

test("missing or garbage settings.json reads as not narrowed and never throws", () => {
	const dir = mkdtempSync(join(tmpdir(), "codemode-narrowed-"));
	const narrowed = new CodemodeNarrowedSettings(dir);
	assert.equal(narrowed.isNarrowed("1"), false, "missing file = not narrowed");
	for (const junk of ["not json{", "[]", '"text"', "42", JSON.stringify({ codemodeNarrowed: "junk" }), JSON.stringify({ codemodeNarrowed: [1] }), JSON.stringify({ codemodeNarrowed: { "1": "yes", "2": 1 } })]) {
		writeFileSync(join(dir, "settings.json"), junk);
		assert.equal(narrowed.isNarrowed("1"), false, `garbage ${junk} = not narrowed`);
		assert.equal(narrowed.isNarrowed("2"), false, "only an exact true counts");
	}
	// Setting onto a garbage file recovers instead of throwing.
	writeFileSync(join(dir, "settings.json"), "not json{");
	assert.doesNotThrow(() => narrowed.set("5"));
	assert.equal(narrowed.isNarrowed("5"), true);
	assert.doesNotThrow(() => narrowed.clear("5"));
	assert.equal(narrowed.isNarrowed("5"), false);
});

test("prune drops only the given ids", () => {
	const dir = mkdtempSync(join(tmpdir(), "codemode-narrowed-"));
	const narrowed = new CodemodeNarrowedSettings(dir);
	narrowed.set("1");
	narrowed.set("2");
	narrowed.set("3");
	narrowed.prune(new Set(["1", "3"]));
	assert.equal(narrowed.isNarrowed("1"), false);
	assert.equal(narrowed.isNarrowed("2"), true, "an unlisted chat keeps its marker");
	assert.equal(narrowed.isNarrowed("3"), false);
	// B3b flip: codemodeNarrowed persists as per-key SQLite backend rows now, not in settings.json, so assert the backend rows directly (equal strength: the exact map).
	assert.deepEqual(backendRows(dir), { "2": true });
	narrowed.prune(new Set());
	assert.equal(narrowed.isNarrowed("2"), true, "pruning an empty set changes nothing");
});

test("set/clear/prune on an unwritable data dir never throw", () => {
	const root = mkdtempSync(join(tmpdir(), "codemode-narrowed-"));
	const blocker = join(root, "blocker");
	writeFileSync(blocker, "a regular file, not a directory");
	// The chat-state DB lives under a regular file: the backend cannot open there.
	const narrowed = new CodemodeNarrowedSettings(join(blocker, "data"));
	// B3b flip (fail-fast Q3): getters no longer swallow backend open failures, so this assert expects the throw instead of false; only the setters below still swallow+log.
	assert.throws(() => narrowed.isNarrowed("1"), Error, "getter fails fast on an unwritable data dir (Q3)");
	assert.doesNotThrow(() => narrowed.set("1"), "set swallows the write failure");
	assert.doesNotThrow(() => narrowed.clear("1"), "clear swallows the write failure");
	assert.doesNotThrow(() => narrowed.prune(new Set(["1"])), "prune swallows the write failure");
	// B3b flip (fail-fast Q3): the getter still throws — nothing was persisted, and getters do not swallow backend errors.
	assert.throws(() => narrowed.isNarrowed("1"), Error, "getter still fails fast: nothing could be persisted");
});
