// NOTE-MARKER: a request-only [billion-context]/[delegate-budget] note must not take the
// Claude cache_control marker. moveCacheMarkerOffNotes moves it to the last block before
// the note; payloads without a marker (non-Claude APIs) are returned untouched (undefined).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { moveCacheMarkerOffNotes } from "../src/extensions/billion-context/cache-marker.ts";

const CC = { type: "ephemeral" };
const txt = (text: string, marker = false): any => (marker ? { type: "text", text, cache_control: CC } : { type: "text", text });
const user = (content: unknown): any => ({ role: "user", content });
const bcNote = (marker = true): any => user([txt("[billion-context] Folded ranges in this context: m00001-m00010. Compress older ranges now.", marker)]);
const budgetNote = (marker = true): any => user([txt("[delegate-budget] About 90% of your budget is used (x). Finish your report now.", marker)]);
const countMarkers = (payload: any): number => (payload.messages as any[]).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b?.cache_control).length;
const lastBlock = (m: any): any => (Array.isArray(m.content) ? m.content[m.content.length - 1] : undefined);

test("note last: marker moves to the block before it, count preserved, other fields kept", () => {
	const payload: any = { model: "claude-x", stream: true, messages: [user([txt("first"), txt("second")]), bcNote(true)] };
	const next: any = moveCacheMarkerOffNotes(payload);
	assert.ok(next, "a rewritten payload is returned");
	assert.notEqual(next, payload, "a new payload object is returned");
	assert.equal(next.model, "claude-x");
	assert.equal(next.stream, true);
	assert.equal(countMarkers(next), 1, "exactly one marker remains");
	assert.deepEqual(lastBlock(next.messages[0]).cache_control, CC, "marker lands on the last real block");
	assert.equal(lastBlock(next.messages[0]).text, "second");
	assert.equal(lastBlock(next.messages[1]).cache_control, undefined, "note block no longer carries the marker");
	assert.ok(lastBlock(next.messages[1]).text.startsWith("[billion-context]"), "note text unchanged");
	assert.deepEqual(lastBlock(payload.messages[1]).cache_control, CC, "input payload is not mutated");
});

test("empty trailing system effort message does not block the move", () => {
	const payload: any = { messages: [user([txt("real")]), bcNote(true), { role: "system", content: [] }] };
	const next: any = moveCacheMarkerOffNotes(payload);
	assert.ok(next);
	assert.deepEqual(lastBlock(next.messages[0]).cache_control, CC, "marker on the real block");
	assert.equal(lastBlock(next.messages[1]).cache_control, undefined, "note stripped");
	assert.deepEqual(next.messages[2], { role: "system", content: [] }, "empty system message untouched");
	assert.equal(countMarkers(next), 1);
});

test("two notes (billion-context then delegate-budget): marker skips both to the last real block", () => {
	const payload: any = { messages: [user([txt("real")]), bcNote(false), budgetNote(true)] };
	const next: any = moveCacheMarkerOffNotes(payload);
	assert.ok(next);
	assert.deepEqual(lastBlock(next.messages[0]).cache_control, CC);
	assert.equal(countMarkers(next), 1);
	assert.equal(lastBlock(next.messages[2]).cache_control, undefined, "budget note stripped");
});

test("plain-string message before the note becomes a marked text block", () => {
	const payload: any = { messages: [user("hello there"), bcNote(true)] };
	const next: any = moveCacheMarkerOffNotes(payload);
	assert.ok(next);
	assert.deepEqual(next.messages[0].content, [{ type: "text", text: "hello there", cache_control: CC }]);
	assert.equal(lastBlock(next.messages[1]).cache_control, undefined);
});

test("no marker anywhere: untouched; malformed payloads: untouched", () => {
	assert.equal(moveCacheMarkerOffNotes({ messages: [user([txt("real")]), bcNote(false)] }), undefined);
	assert.equal(moveCacheMarkerOffNotes({ messages: [] }), undefined);
	assert.equal(moveCacheMarkerOffNotes({}), undefined);
	assert.equal(moveCacheMarkerOffNotes(null), undefined);
	assert.equal(moveCacheMarkerOffNotes("nope"), undefined);
	assert.equal(moveCacheMarkerOffNotes({ messages: "nope" }), undefined);
});

test("marker on a real last message with no note after it: untouched", () => {
	const payload: any = { messages: [user([txt("older")]), user([txt("latest", true)])] };
	assert.equal(moveCacheMarkerOffNotes(payload), undefined);
});

test("a real user message merely mentioning [billion-context] is not treated as a note", () => {
	const mention = user([txt("I saw [billion-context] in the logs yesterday", true)]);
	assert.equal(moveCacheMarkerOffNotes({ messages: [user([txt("older")]), mention] }), undefined, "mention carrying the marker stays");
	const mentionPlain = user([txt("I saw [billion-context] in the logs yesterday")]);
	const payload: any = { messages: [mentionPlain, bcNote(true)] };
	const next: any = moveCacheMarkerOffNotes(payload);
	assert.ok(next, "a true note after a mention still moves the marker");
	assert.equal(lastBlock(next.messages[0]).cache_control, CC, "marker lands on the mentioning (real) message");
});

test("only notes before the marked note: untouched", () => {
	const payload: any = { messages: [bcNote(false), budgetNote(true)] };
	assert.equal(moveCacheMarkerOffNotes(payload), undefined);
});

test("non-markable last block before the note: untouched", () => {
	const payload: any = { messages: [user([{ type: "thinking", thinking: "hmm" }]), bcNote(true)] };
	assert.equal(moveCacheMarkerOffNotes(payload), undefined);
});

test("tool_result target before the note receives the marker", () => {
	const toolResult: any = { role: "toolResult", toolCallId: "t1", toolName: "bash", content: [{ type: "text", text: "search output" }] };
	const payload: any = { messages: [toolResult, bcNote(true)] };
	const next: any = moveCacheMarkerOffNotes(payload);
	assert.ok(next);
	assert.deepEqual(lastBlock(next.messages[0]).cache_control, CC, "marker lands on the tool_result text block");
	assert.equal(countMarkers(next), 1);
});

test("re-running on an already-moved payload is a no-op", () => {
	const payload: any = { messages: [user([txt("real")]), bcNote(true)] };
	const once: any = moveCacheMarkerOffNotes(payload);
	assert.ok(once);
	assert.equal(moveCacheMarkerOffNotes(once), undefined, "second run leaves the moved payload alone");
});

test("malformed elements return undefined instead of throwing", () => {
	const nullTarget: any = { messages: [user(null), bcNote(true)] };
	assert.doesNotThrow(() => moveCacheMarkerOffNotes(nullTarget));
	assert.equal(moveCacheMarkerOffNotes(nullTarget), undefined);
	const objectTarget: any = { messages: [user({ text: "x" }), bcNote(true)] };
	assert.equal(moveCacheMarkerOffNotes(objectTarget), undefined);
	const nullElement: any = { messages: [null, user([txt("real")]), bcNote(true)] };
	const next: any = moveCacheMarkerOffNotes(nullElement);
	assert.ok(next, "null element before the note is skipped like an empty one");
	assert.deepEqual(lastBlock(next.messages[1]).cache_control, CC);
});
test("wiring: nudge.ts registers beforeProviderRequest using moveCacheMarkerOffNotes", () => {
	const src = readFileSync(new URL("../src/extensions/billion-context/nudge.ts", import.meta.url), "utf8");
	assert.ok(src.includes("beforeProviderRequest"), "beforeProviderRequest hook registered");
	assert.ok(src.includes("moveCacheMarkerOffNotes"), "helper used by the hook");
	assert.ok(src.includes("cache-marker"), "helper imported from cache-marker.ts");
});
