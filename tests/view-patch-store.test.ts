import { test } from "node:test";
import assert from "node:assert/strict";
import { createViewPatchStore } from "../public/view-patch.js";

// Arch E1 client store (public/view-patch.js), pure: full baseline + patch chain must
// reconstruct exactly the entries a fresh full view would carry (the E3 reconnect
// equality property, at unit level). Patch fixtures mirror src/ws/view-patch.ts output.

function makeEntry(i: number) {
	return { id: `m${String(i).padStart(5, "0")}`, kind: "pi.user", data: { text: `entry ${i}` } };
}

function makeEntries(from: number, toExclusive: number) {
	const entries = [];
	for (let i = from; i < toExclusive; i++) entries.push(makeEntry(i));
	return entries;
}

function patch(overrides: Record<string, unknown> = {}) {
	return {
		conversationId: 7,
		seq: 2,
		baseSeq: 1,
		entries: [] as unknown[],
		droppedIds: [] as string[],
		...overrides,
	};
}

test("applyFull sets the baseline entries and seq", () => {
	const store = createViewPatchStore();
	const result = store.applyFull(7, 1, makeEntries(0, 3));
	assert.deepEqual(result.entries, makeEntries(0, 3));
	assert.deepEqual(store.entries(), makeEntries(0, 3));
	assert.equal(store.seq, 1);
	assert.equal(store.conversationId, 7);
	assert.equal(store.stale, false);
});

test("a patch chain reconstructs the same entries as a fresh full view", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 3));
	const first = store.applyPatch(patch({ entries: [makeEntry(3)] }));
	assert.deepEqual(first.entries, makeEntries(0, 4));
	assert.equal(first.changed, true);
	const second = store.applyPatch(patch({ seq: 3, baseSeq: 2, entries: [makeEntry(4), makeEntry(5)] }));
	assert.deepEqual(second.entries, makeEntries(0, 6));
	assert.equal(store.seq, 3);
});

test("a patch that appends an already-present id dedupes and reports no change", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 3));
	// Joiner case: the full view already carried the tail entry the broadcast
	// baseline had not sent yet, so the next patch appends it again.
	const result = store.applyPatch(patch({ entries: [makeEntry(2)] }));
	assert.equal(result.changed, false);
	assert.deepEqual(store.entries(), makeEntries(0, 3));
	assert.equal(store.seq, 2);
});

// PLAN LE2 flip (deliberate): dropped entries are RETAINED in the held-earlier
// segment instead of deleted, so the reader keeps a contiguous transcript.
// The joined list is unchanged by the move alone, so a drop-only patch reports
// changed: false (nothing new to render).
test("droppedIds retain entries in the held-earlier segment; unknown dropped ids are ignored", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 5));
	const result = store.applyPatch(patch({ droppedIds: ["m00000", "m00001", "m99999"] }));
	assert.equal(result.changed, false);
	assert.deepEqual(store.entries(), makeEntries(0, 5));
	const noop = store.applyPatch(patch({ seq: 3, baseSeq: 2, droppedIds: ["m99999"] }));
	assert.equal(noop.changed, false);
	assert.deepEqual(store.entries(), makeEntries(0, 5));
});

// PLAN LE2 flip (deliberate): the dropped numeric-id entry is retained in the
// held-earlier segment, ahead of the appended one, instead of deleted.
test("numeric entry ids key the same as their string form", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, [{ id: 5, kind: "pi.user" }]);
	const result = store.applyPatch(patch({ droppedIds: ["5"], entries: [{ id: 6, kind: "pi.user" }] }));
	assert.deepEqual(result.entries, [{ id: 5, kind: "pi.user" }, { id: 6, kind: "pi.user" }]);
});

test("a skipped seq is a gap: stale until the next full, entries untouched", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 3));
	const gap = store.applyPatch(patch({ seq: 3, baseSeq: 2, entries: [makeEntry(3)] }));
	assert.deepEqual(gap, { gap: true });
	assert.equal(store.stale, true);
	assert.deepEqual(store.entries(), makeEntries(0, 3));
	assert.equal(store.seq, 1);
	// Even the patch that would have filled the hole is refused while stale.
	const stillGap = store.applyPatch(patch({ entries: [makeEntry(3)] }));
	assert.deepEqual(stillGap, { gap: true });
	// A full resync clears stale and re-baselines.
	const full = store.applyFull(7, 9, makeEntries(0, 4));
	assert.equal(store.stale, false);
	assert.equal(store.seq, 9);
	assert.deepEqual(full.entries, makeEntries(0, 4));
});

test("a patch for another conversation is a gap", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2));
	assert.deepEqual(store.applyPatch(patch({ conversationId: 8 })), { gap: true });
	assert.equal(store.stale, true);
});

test("a patch before any full baseline is a gap", () => {
	const store = createViewPatchStore();
	assert.deepEqual(store.applyPatch(patch()), { gap: true });
});

test("an id-less patch entry is a gap and mutates nothing", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2));
	const gap = store.applyPatch(patch({ entries: [makeEntry(2), { kind: "pi.user" }] }));
	assert.deepEqual(gap, { gap: true });
	assert.deepEqual(store.entries(), makeEntries(0, 2));
	assert.equal(store.seq, 1);
});

test("a patch with non-array entries is a gap, not a throw, and mutates nothing", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2));
	const gap = store.applyPatch(patch({ entries: 5 }));
	assert.deepEqual(gap, { gap: true });
	assert.equal(store.stale, true);
	assert.deepEqual(store.entries(), makeEntries(0, 2));
	assert.equal(store.seq, 1);
});

test("a patch with non-array droppedIds is a gap, not a throw, and mutates nothing", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2));
	const gap = store.applyPatch(patch({ droppedIds: "m00000" }));
	assert.deepEqual(gap, { gap: true });
	assert.deepEqual(store.entries(), makeEntries(0, 2));
	assert.equal(store.seq, 1);
});

test("applyFull with non-array entries gaps and keeps last-good entries instead of throwing", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2));
	const result = store.applyFull(7, 4, "not entries");
	assert.equal(result.gap, true, "malformed full reports a gap so the caller resyncs");
	assert.deepEqual(result.entries, makeEntries(0, 2), "same-conversation last-good entries are kept, not blanked");
	assert.deepEqual(store.entries(), makeEntries(0, 2));
	assert.equal(store.seq, 1, "seq is not advanced by a malformed full");
	assert.equal(store.stale, true);
	assert.deepEqual(store.applyPatch(patch({ seq: 2, baseSeq: 1 })), { gap: true }, "patches still gap while stale");
	// A different conversation has no last-good entries to keep.
	const switched = store.applyFull(8, 9, "not entries either");
	assert.equal(switched.gap, true);
	assert.deepEqual(switched.entries, []);
	assert.equal(store.seq, 9);
	assert.equal(store.stale, true);
	// A well-formed full afterwards recovers the store.
	store.applyFull(8, 10, makeEntries(0, 1));
	assert.equal(store.stale, false);
	assert.deepEqual(store.entries(), makeEntries(0, 1));
});

test("applyFull with a non-integer seq stores null seq so patches gap until a good full", () => {
	const store = createViewPatchStore();
	const result = store.applyFull(7, "x", makeEntries(0, 2));
	assert.deepEqual(result.entries, makeEntries(0, 2));
	assert.equal(store.seq, null);
	assert.deepEqual(store.applyPatch(patch({ seq: 1, baseSeq: 0 })), { gap: true });
	// A well-formed full afterwards recovers the store.
	store.applyFull(7, 3, makeEntries(0, 1));
	const ok = store.applyPatch(patch({ seq: 4, baseSeq: 3, entries: [makeEntry(1)] }));
	assert.equal(ok.gap, undefined);
	assert.deepEqual(store.entries(), makeEntries(0, 2));
});

test("applyFull forgets versions of ids it no longer carries", () => {
	const store = createViewPatchStore();
	const first = store.applyFull(7, 1, [makeEntry(1), makeEntry(2)]);
	const shrunk = store.applyFull(7, 2, [makeEntry(1)]);
	assert.deepEqual(shrunk.versions, [first.versions[0]], "surviving id keeps its version");
	const regrown = store.applyFull(7, 3, [makeEntry(1), makeEntry(2)]);
	assert.notEqual(regrown.versions[1], first.versions[1], "a pruned id that returns gets a fresh version");
});

test("reset clears baseline, seq, and staleness", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2));
	store.applyPatch(patch({ conversationId: 8 }));
	assert.equal(store.stale, true);
	store.reset();
	assert.equal(store.seq, null);
	assert.equal(store.conversationId, null);
	assert.equal(store.stale, false);
	assert.deepEqual(store.entries(), []);
});

// PLAN LE2: prependEarlier pages (ascending) join the front of the held-earlier
// segment, ahead of entries the window dropped and ahead of the window itself.
test("prependEarlier adds a page before retained drops and the window, in order", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(10, 15));
	store.applyPatch(patch({ droppedIds: ["m00010", "m00011"], entries: [makeEntry(15)] }));
	assert.deepEqual(store.entries(), makeEntries(10, 16));
	const page = store.prependEarlier(makeEntries(8, 10));
	assert.equal(page.changed, true);
	assert.deepEqual(page.entries, makeEntries(8, 16));
	assert.deepEqual(store.entries(), makeEntries(8, 16));
});

test("prependEarlier dedupes overlap with held ids and within the page", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(10, 13));
	const page = store.prependEarlier([makeEntry(8), makeEntry(8), makeEntry(9), makeEntry(10)]);
	assert.equal(page.changed, true);
	assert.deepEqual(page.entries, makeEntries(8, 13));
	// A duplicate-only page mutates nothing and reports no change, so the caller
	// can stop auto-loading instead of re-requesting the same page forever.
	const dup = store.prependEarlier([makeEntry(8), makeEntry(9)]);
	assert.equal(dup.changed, false);
	assert.deepEqual(store.entries(), makeEntries(8, 13));
});

test("prependEarlier refuses while stale, before any baseline, and for malformed pages", () => {
	const fresh = createViewPatchStore();
	const beforeBaseline = fresh.prependEarlier(makeEntries(0, 2));
	assert.equal(beforeBaseline.changed, false);
	assert.deepEqual(fresh.entries(), []);

	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(10, 13));
	// An id-less entry anywhere in the page refuses the whole page, mutating nothing.
	const idless = store.prependEarlier([makeEntry(8), { kind: "pi.user" }]);
	assert.equal(idless.changed, false);
	assert.deepEqual(store.entries(), makeEntries(10, 13));
	const nonArray = store.prependEarlier("nope" as unknown as never);
	assert.equal(nonArray.changed, false);
	assert.deepEqual(store.entries(), makeEntries(10, 13));
	// While stale (gap seen, awaiting a full resync) pages are refused.
	store.applyPatch(patch({ seq: 9, baseSeq: 8, entries: [makeEntry(13)] }));
	assert.equal(store.stale, true);
	const whileStale = store.prependEarlier(makeEntries(8, 10));
	assert.equal(whileStale.changed, false);
	assert.deepEqual(store.entries(), makeEntries(10, 13));
});

test("prependEarlier skips numeric-id entries at or after the oldest held id", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, [{ id: 100, kind: "pi.user" }, { id: 101, kind: "pi.user" }]);
	const page = store.prependEarlier([{ id: 150, kind: "pi.user" }, { id: 90, kind: "pi.user" }]);
	assert.equal(page.changed, true);
	assert.deepEqual(page.entries.map((e) => e.id), [90, 100, 101]);
});

test("applyFull clears the held-earlier segment (wholesale rebaseline)", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(10, 15));
	store.applyPatch(patch({ droppedIds: ["m00010"], entries: [makeEntry(15)] }));
	store.prependEarlier(makeEntries(8, 10));
	assert.deepEqual(store.entries(), makeEntries(8, 16));
	const full = store.applyFull(7, 9, makeEntries(20, 23));
	assert.deepEqual(full.entries, makeEntries(20, 23));
	assert.equal(store.oldestId(), "m00020");
});

test("reset clears the held-earlier segment too", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(10, 13));
	store.prependEarlier(makeEntries(8, 10));
	store.reset();
	assert.deepEqual(store.entries(), []);
	assert.equal(store.oldestId(), undefined);
});

test("oldestId tracks the window first, retained drops, then prepended pages", () => {
	const store = createViewPatchStore();
	assert.equal(store.oldestId(), undefined);
	store.applyFull(7, 1, makeEntries(10, 15));
	assert.equal(store.oldestId(), "m00010");
	// Dropping from the window retains the entries, so the oldest stays put.
	store.applyPatch(patch({ droppedIds: ["m00010", "m00011"], entries: [makeEntry(15)] }));
	assert.equal(store.oldestId(), "m00010");
	store.prependEarlier(makeEntries(8, 10));
	assert.equal(store.oldestId(), "m00008");
});

test("generation bumps on applyFull/reset and stale-generation pages are refused (reviewer M1)", () => {
	const store = createViewPatchStore();
	const g0 = store.generation();
	store.applyFull(7, 1, makeEntries(10, 15));
	const g1 = store.generation();
	assert.ok(g1 > g0);
	// A page fetched against the current baseline prepends normally.
	assert.equal(store.prependEarlier(makeEntries(8, 10), g1).changed, true);
	assert.equal(store.oldestId(), "m00008");
	// After a rebaseline the old generation is stale: the page is refused and
	// nothing mutates (no silent gap below the new window).
	store.applyFull(7, 2, makeEntries(20, 25));
	const refused = store.prependEarlier(makeEntries(18, 20), g1);
	assert.equal(refused.changed, false);
	assert.deepEqual(store.entries(), makeEntries(20, 25));
	// Omitting the expected generation keeps the prior unguarded behavior.
	assert.equal(store.prependEarlier(makeEntries(18, 20)).changed, true);
	store.reset();
	assert.ok(store.generation() > g1);
});
test("versions align with entries and survive a full re-parse (E-followup)", () => {
	const store = createViewPatchStore();
	const first = store.applyFull(7, 1, [makeEntry(1), makeEntry(2), makeEntry(3)]);
	assert.equal(first.versions.length, 3);
	// A fresh full view re-parses entries into new objects; same ids keep versions.
	const reparsed = store.applyFull(7, 5, [makeEntry(1), makeEntry(2), makeEntry(3), makeEntry(4)]);
	assert.deepEqual(reparsed.versions.slice(0, 3), first.versions);
	assert.equal(typeof reparsed.versions[3], "number");
	assert.ok(!first.versions.includes(reparsed.versions[3]), "new id gets a new version");
});

test("patch appends keep existing versions and version new entries (E-followup)", () => {
	const store = createViewPatchStore();
	const base = store.applyFull(7, 1, [makeEntry(1), makeEntry(2)]);
	const patched = store.applyPatch(patch({ entries: [makeEntry(2), makeEntry(3)] }));
	assert.equal(patched.gap, undefined);
	assert.deepEqual(patched.versions.slice(0, 2), base.versions);
	assert.ok(!base.versions.includes(patched.versions[2]), "appended entry gets a new version (deduped re-append keeps the old one)");
});

test("id-less entries get a fresh version on every applyFull (E-followup)", () => {
	const store = createViewPatchStore();
	const idless = () => ({ kind: "pi.user", data: { text: "no id" } });
	const first = store.applyFull(7, 1, [idless()]);
	const second = store.applyFull(7, 2, [idless()]);
	assert.notEqual(second.versions[0], first.versions[0]);
});

test("conversation change and reset re-version entries (E-followup)", () => {
	const store = createViewPatchStore();
	const first = store.applyFull(7, 1, [makeEntry(1)]);
	const other = store.applyFull(8, 1, [makeEntry(1)]);
	assert.notEqual(other.versions[0], first.versions[0], "same id in a new conversation does not reuse the version");
	store.reset();
	const after = store.applyFull(7, 1, [makeEntry(1)]);
	assert.notEqual(after.versions[0], other.versions[0]);
});

// LIVE-STREAM (LS-2): the client store keeps the live partial beside entries;
// appends apply only on a key match, anything else is a gap (resync).
test("live: applyFull stores the live partial beside entries", () => {
	const store = createViewPatchStore();
	const live = { key: "k1", blocks: [{ kind: "thinking", text: "abc" }] };
	store.applyFull(7, 1, makeEntries(0, 2), live);
	assert.deepEqual(store.live(), live);
	store.applyFull(7, 2, makeEntries(0, 2));
	assert.equal(store.live(), null, "a full view without live rebaselines to no live block");
});

test("live: key-matched appends grow the stored partial and report liveChanged only", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2), { key: "k1", blocks: [{ kind: "thinking", text: "abc" }, { kind: "text", text: "de" }] });
	const result = store.applyPatch(patch({ liveDelta: { key: "k1", appends: [{ index: 0, text: "def" }, { index: 1, text: "f" }] } }));
	assert.equal(result.gap, undefined);
	assert.equal(result.changed, false);
	assert.equal(result.liveChanged, true);
	assert.deepEqual(store.live(), { key: "k1", blocks: [{ kind: "thinking", text: "abcdef" }, { kind: "text", text: "def" }] });
});

test("live: appends on a stale key are a gap and mutate nothing", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2), { key: "k1", blocks: [{ kind: "thinking", text: "abc" }] });
	const seqBefore = store.seq;
	const result = store.applyPatch(patch({ entries: [makeEntry(2)], liveDelta: { key: "other", appends: [{ index: 0, text: "x" }] } }));
	assert.equal(result.gap, true);
	assert.equal(store.stale, true);
	assert.equal(store.seq, seqBefore);
	assert.deepEqual(store.entries(), makeEntries(0, 2));
	assert.deepEqual(store.live(), { key: "k1", blocks: [{ kind: "thinking", text: "abc" }] });
});

test("live: generation-end reset drops the block in the same patch as the committed entry", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2), { key: "k1", blocks: [{ kind: "thinking", text: "abc" }] });
	const result = store.applyPatch(patch({ entries: [makeEntry(2)], liveDelta: { reset: true, live: null } }));
	assert.equal(result.gap, undefined);
	assert.equal(result.changed, true);
	assert.equal(result.liveChanged, true);
	assert.equal(store.live(), null);
	assert.deepEqual(store.entries(), makeEntries(0, 3));
});

test("live: a malformed reset payload is a gap, not a throw", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2), { key: "k1", blocks: [{ kind: "thinking", text: "abc" }] });
	const result = store.applyPatch(patch({ liveDelta: { reset: true, live: { key: 7, blocks: "no" } } }));
	assert.equal(result.gap, true);
	assert.equal(store.stale, true);
	assert.deepEqual(store.live(), { key: "k1", blocks: [{ kind: "thinking", text: "abc" }] });
});

test("live: a malformed full view on a conversation switch drops the previous live partial", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 2), { key: "k1", blocks: [{ kind: "text", text: "hi" }] });
	assert.deepEqual(store.live(), { key: "k1", blocks: [{ kind: "text", text: "hi" }] });
	const result = store.applyFull(9, 1, "bad" as never);
	assert.equal(result.gap, true);
	assert.equal(store.conversationId, 9);
	assert.equal(store.live(), null);
});
