import { test } from "node:test";
import assert from "node:assert/strict";
import type { LivePartial, ViewMessage } from "../shared/protocol.js";
import { createViewPatchState, diffView, VIEW_PATCH_SETTINGS_FIELDS } from "../src/ws/view-patch.js";
import { createViewPatchStore } from "../public/view-patch.js";
import { livePartial } from "../src/agent/live-partial.js";

// Arch E1 server diff builder (src/ws/view-patch.ts), pure: no socket, no server boot.
// Entry fixture follows the Arch D shape (ids m00000…, ~200-char text, NOTES 2026-12-15).

function makeEntry(i: number) {
	return { id: `m${String(i).padStart(5, "0")}`, kind: "pi.user", data: { text: "x".repeat(200) } };
}

function makeEntries(from: number, toExclusive: number) {
	const entries = [];
	for (let i = from; i < toExclusive; i++) entries.push(makeEntry(i));
	return entries;
}

function fullView(entries: unknown[], overrides: Partial<ViewMessage> = {}): ViewMessage {
	return {
		type: "view",
		view: { entries },
		conversationId: 7,
		notice: undefined,
		working: null,
		workingDetail: null,
		review: { on: false },
		keepGoing: { on: false },
		billionContext: { on: true },
		delegates: true,
		internet: { on: true, inherited: false },
		thinking: { level: null, global: "off" },
		model: { provider: "p", modelId: "m", default: { provider: "p", modelId: "m" } },
		questions: [],
		queued: [],
		pushes: [],
		subagents: [],
		delegateCounts: { running: 0, max: 4 },
		stats: {},
		live: null,
		...overrides,
	};
}

// Broadcast a full view through the builder and return the committed state, as the
// E2 caller will: first diff is kind "full", its state becomes the baseline.
function baseline(entries: unknown[], overrides: Partial<ViewMessage> = {}) {
	const diff = diffView(createViewPatchState(), fullView(entries, overrides));
	assert.equal(diff.kind, "full");
	return diff.state;
}

test("the first broadcast for a chat is a full result with seq 1 and the ids as baseline", () => {
	const diff = diffView(createViewPatchState(), fullView(makeEntries(0, 3)));
	assert.equal(diff.kind, "full");
	if (diff.kind !== "full") return;
	assert.equal(diff.seq, 1);
	assert.deepEqual(diff.state.entryIds, ["m00000", "m00001", "m00002"]);
	assert.equal(diff.state.seq, 1);
});

test("an append-only update patches with just the new entry and no dropped ids", () => {
	const state = baseline(makeEntries(0, 3));
	const diff = diffView(state, fullView(makeEntries(0, 4)));
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	assert.equal(diff.patch.baseSeq, 1);
	assert.equal(diff.patch.seq, 2);
	assert.equal(diff.patch.conversationId, 7);
	assert.deepEqual(diff.patch.entries, [makeEntry(3)]);
	assert.deepEqual(diff.patch.droppedIds, []);
});

test("a patch with no entry change carries empty entries and droppedIds", () => {
	const state = baseline(makeEntries(0, 3));
	const diff = diffView(state, fullView(makeEntries(0, 3)));
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	assert.deepEqual(diff.patch.entries, []);
	assert.deepEqual(diff.patch.droppedIds, []);
});

test("the watch window drop-oldest splice patches as droppedIds plus appends", () => {
	const state = baseline(makeEntries(0, 100));
	const diff = diffView(state, fullView(makeEntries(50, 101)));
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	assert.equal(diff.patch.droppedIds.length, 50);
	assert.equal(diff.patch.droppedIds[0], "m00000");
	assert.equal(diff.patch.droppedIds[49], "m00049");
	assert.deepEqual(diff.patch.entries, [makeEntry(100)]);
	assert.deepEqual(diff.state.entryIds.length, 51);
});

test("a middle removal degrades to full", () => {
	const state = baseline(makeEntries(0, 4));
	const entries = makeEntries(0, 4).filter((e) => e.id !== "m00002");
	const diff = diffView(state, fullView(entries));
	assert.equal(diff.kind, "full");
});

test("a reorder degrades to full", () => {
	const state = baseline(makeEntries(0, 3));
	const entries = makeEntries(0, 3).reverse();
	const diff = diffView(state, fullView(entries));
	assert.equal(diff.kind, "full");
});

test("an entry without an id degrades to full, and stays full on the next diff", () => {
	const state = baseline(makeEntries(0, 2));
	const withAnonymous = [...makeEntries(0, 2), { kind: "pi.user", data: { text: "no id" } }];
	const diff = diffView(state, fullView(withAnonymous));
	assert.equal(diff.kind, "full");
	// The unreadable ids became no baseline, so the following diff cannot patch either.
	const next = diffView(diff.state, fullView(withAnonymous));
	assert.equal(next.kind, "full");
});

test("duplicate entry ids degrade to full", () => {
	const state = baseline(makeEntries(0, 2));
	const dup = [...makeEntries(0, 2), makeEntry(1)];
	assert.equal(diffView(state, fullView(dup)).kind, "full");
});

test("changed settings ride the patch; unchanged settings are omitted", () => {
	const state = baseline(makeEntries(0, 2));
	const diff = diffView(
		state,
		fullView(makeEntries(0, 2), {
			review: { on: true, reviewerModel: "claude-sonnet" },
			billionContext: { on: true, compressKeepRecent: 5 },
		}),
	);
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	// Settings ride flat on the patch (mirroring ViewMessage) only where changed.
	assert.deepEqual(VIEW_PATCH_SETTINGS_FIELDS.filter((f) => f in diff.patch).sort(), ["billionContext", "review"]);
	assert.deepEqual(diff.patch.review, { on: true, reviewerModel: "claude-sonnet" });
	assert.deepEqual(diff.patch.billionContext, { on: true, compressKeepRecent: 5 });
	// The committed state snapshots the new values: the same view again patches empty.
	const again = diffView(diff.state, fullView(makeEntries(0, 2), {
		review: { on: true, reviewerModel: "claude-sonnet" },
		billionContext: { on: true, compressKeepRecent: 5 },
	}));
	assert.equal(again.kind, "patch");
	if (again.kind !== "patch") return;
	assert.deepEqual(VIEW_PATCH_SETTINGS_FIELDS.filter((f) => f in again.patch), []);
});

test("volatile fields ride every patch verbatim", () => {
	const state = baseline(makeEntries(0, 2));
	const stats = { tokens: 42 };
	const diff = diffView(state, fullView(makeEntries(0, 3), {
		notice: "turn limit",
		working: "Thinking…",
		stats,
		queued: [{ id: 1 }],
	}));
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	assert.equal(diff.patch.notice, "turn limit");
	assert.equal(diff.patch.working, "Thinking…");
	assert.equal(diff.patch.stats, stats);
	assert.deepEqual(diff.patch.queued, [{ id: 1 }]);
});

test("diffView does not mutate the input state", () => {
	const state = baseline(makeEntries(0, 3));
	const before = JSON.stringify(state);
	diffView(state, fullView(makeEntries(50, 53), { review: { on: true } }));
	assert.equal(JSON.stringify(state), before);
});

test("seq mints monotonically across a full -> patch -> patch chain", () => {
	let diff = diffView(createViewPatchState(), fullView(makeEntries(0, 2)));
	assert.equal(diff.kind, "full");
	if (diff.kind !== "full") return;
	diff = diffView(diff.state, fullView(makeEntries(0, 3)));
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	assert.equal(diff.patch.seq, 2);
	diff = diffView(diff.state, fullView(makeEntries(0, 4)));
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	assert.equal(diff.patch.seq, 3);
	assert.equal(diff.patch.baseSeq, 2);
});

// Arch E3 roundtrip: builder patches fed into the client store (append, then drop-front
// splice) reconstruct exactly the entries a fresh full view carries — the reconnect
// equality property at the seam where server and client meet.
// Branch-review LOW: an unreadable baseline (entryIds [] from a degrade) must not
// vacuously prefix-match the next readable diff into a patch — clients could keep
// ghost entries. The readable diff goes full, and only then rebaselines to patching.
test("an unreadable baseline stays full when entries become readable, then patches", () => {
	const unreadable = diffView(createViewPatchState(), fullView([{ kind: "pi.user", data: { text: "no id" } }]));
	assert.equal(unreadable.kind, "full");
	const next = diffView(unreadable.state, fullView(makeEntries(0, 3)));
	assert.equal(next.kind, "full");
	const after = diffView(next.state, fullView(makeEntries(0, 4)));
	assert.equal(after.kind, "patch");
});

test("builder patch chain feeds the client store to the retained transcript whose window suffix equals a fresh full view", () => {
	const store = createViewPatchStore();
	let diff = diffView(createViewPatchState(), fullView(makeEntries(0, 10)));
	assert.equal(diff.kind, "full");
	if (diff.kind !== "full") return;
	store.applyFull(7, diff.seq, makeEntries(0, 10));
	diff = diffView(diff.state, fullView(makeEntries(0, 12)));
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	assert.equal(store.applyPatch(diff.patch).gap, undefined);
	diff = diffView(diff.state, fullView(makeEntries(5, 15)));
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	assert.equal(store.applyPatch(diff.patch).gap, undefined);
	// PLAN LE2 flip (deliberate): dropped window-front entries are retained in
	// the held-earlier segment, so the store holds the full retained transcript
	// (0..15) and no longer equals the fresh full view; its window suffix does.
	assert.deepEqual(store.entries(), makeEntries(0, 15));
	assert.deepEqual(store.entries().slice(-10), makeEntries(5, 15));
	assert.equal(store.seq, 3);
});

// Arch E acceptance, unit level: patch bytes for one appended entry must not grow
// with chat length (Arch A/D baseline: a 200-entry full payload is ~44–53 KB).
test("patch bytes for one appended entry do not grow with chat length", () => {
	const patchBytesAt = (n: number) => {
		const state = baseline(makeEntries(0, n));
		const diff = diffView(state, fullView(makeEntries(0, n + 1)));
		assert.equal(diff.kind, "patch");
		if (diff.kind !== "patch") return 0;
		return Buffer.byteLength(JSON.stringify(diff.patch));
	};
	const at10 = patchBytesAt(10);
	const at200 = patchBytesAt(200);
	assert.ok(at200 <= at10 * 1.5, `patch at 200 (${at200} B) grew vs patch at 10 (${at10} B)`);
	const full200 = Buffer.byteLength(JSON.stringify(fullView(makeEntries(0, 200))));
	assert.ok(at200 < full200 / 5, `patch (${at200} B) not far below full 200-entry payload (${full200} B)`);
});

// LIVE-STREAM (LS-2): liveDelta derivation in the server diff builder.
function liveOf(key: string, blocks: LivePartial["blocks"]): LivePartial {
	return { key, blocks };
}

test("live: first broadcast baseline carries the live key and lengths", () => {
	const state = baseline(makeEntries(0, 3), { live: liveOf("k1", [{ kind: "thinking", text: "abc" }, { kind: "text", text: "de" }]) });
	assert.equal(state.liveKey, "k1");
	assert.deepEqual(state.liveLengths, [3, 2]);
	assert.deepEqual(state.liveKinds, ["thinking", "text"]);
});

test("live: appended-only growth ships just the new slices", () => {
	const state = baseline(makeEntries(0, 3), { live: liveOf("k1", [{ kind: "thinking", text: "abc" }, { kind: "text", text: "de" }]) });
	const diff = diffView(state, fullView(makeEntries(0, 3), { live: liveOf("k1", [{ kind: "thinking", text: "abcdef" }, { kind: "text", text: "de" }]) }));
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	assert.deepEqual(diff.patch.liveDelta, { key: "k1", appends: [{ index: 0, text: "def" }] });
	assert.deepEqual(diff.state.liveLengths, [6, 2]);
});

test("live: unchanged partial ships a null delta", () => {
	const state = baseline(makeEntries(0, 3), { live: liveOf("k1", [{ kind: "thinking", text: "abc" }]) });
	const diff = diffView(state, fullView(makeEntries(0, 4), { live: liveOf("k1", [{ kind: "thinking", text: "abc" }]) }));
	assert.equal(diff.kind, "patch");
	if (diff.kind !== "patch") return;
	assert.equal(diff.patch.liveDelta, null);
});

test("live: key change, shrink, block added, and kind change all reset", () => {
	const start = liveOf("k1", [{ kind: "thinking", text: "abcdef" }]);
	const resets: LivePartial[] = [
		liveOf("k2", [{ kind: "thinking", text: "abcdef" }]),
		liveOf("k1", [{ kind: "thinking", text: "abc" }]),
		liveOf("k1", [{ kind: "thinking", text: "abcdef" }, { kind: "text", text: "x" }]),
		liveOf("k1", [{ kind: "text", text: "abcdef" }]),
	];
	for (const next of resets) {
		const state = baseline(makeEntries(0, 3), { live: start });
		const diff = diffView(state, fullView(makeEntries(0, 3), { live: next }));
		assert.equal(diff.kind, "patch");
		if (diff.kind !== "patch") return;
		assert.deepEqual(diff.patch.liveDelta, { reset: true, live: next });
	}
});

test("live: generation end resets to null once, then stays quiet", () => {
	const state = baseline(makeEntries(0, 3), { live: liveOf("k1", [{ kind: "thinking", text: "abc" }]) });
	const ended = diffView(state, fullView(makeEntries(0, 3), { live: null }));
	assert.equal(ended.kind, "patch");
	if (ended.kind !== "patch") return;
	assert.deepEqual(ended.patch.liveDelta, { reset: true, live: null });
	assert.equal(ended.state.liveKey, null);
	assert.deepEqual(ended.state.liveLengths, []);
	const quiet = diffView(ended.state, fullView(makeEntries(0, 4), { live: null }));
	assert.equal(quiet.kind, "patch");
	if (quiet.kind !== "patch") return;
	assert.equal(quiet.patch.liveDelta, null);
});

test("liveDelta: crossing the 64KB cap resets on every capped advance (sliding suffix never appends)", () => {
	const docsFor = (n: number) => ({
		"pi.live": {
			run: { taskId: 7 },
			generation: { attempt: 1, message: { timestamp: 123, content: [{ type: "text", text: "a".repeat(n - 1) + "b" }] } },
		},
	});
	const live1 = livePartial(docsFor(65000))!;
	const live2 = livePartial(docsFor(70000))!;
	const live3 = livePartial(docsFor(71000))!;
	assert.notEqual(live1.key, live2.key, "cap engagement changes the key");
	assert.notEqual(live2.key, live3.key, "each capped advance changes the key again");
	assert.ok(live2.blocks[0]!.text.startsWith("…"), "capped projection leads with the ellipsis");
	const state = baseline([], { live: live1 });
	const d2 = diffView(state, fullView([], { live: live2 }));
	assert.equal(d2.kind, "patch");
	if (d2.kind !== "patch") return;
	assert.deepEqual(d2.patch.liveDelta, { reset: true, live: live2 });
	const d3 = diffView(d2.state, fullView([], { live: live3 }));
	assert.equal(d3.kind, "patch");
	if (d3.kind !== "patch") return;
	assert.deepEqual(d3.patch.liveDelta, { reset: true, live: live3 });
});
