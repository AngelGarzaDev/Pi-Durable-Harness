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

test("droppedIds remove entries; unknown dropped ids are ignored", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, makeEntries(0, 5));
	const result = store.applyPatch(patch({ droppedIds: ["m00000", "m00001", "m99999"] }));
	assert.equal(result.changed, true);
	assert.deepEqual(store.entries(), makeEntries(2, 5));
	const noop = store.applyPatch(patch({ seq: 3, baseSeq: 2, droppedIds: ["m99999"] }));
	assert.equal(noop.changed, false);
	assert.deepEqual(store.entries(), makeEntries(2, 5));
});

test("numeric entry ids key the same as their string form", () => {
	const store = createViewPatchStore();
	store.applyFull(7, 1, [{ id: 5, kind: "pi.user" }]);
	const result = store.applyPatch(patch({ droppedIds: ["5"], entries: [{ id: 6, kind: "pi.user" }] }));
	assert.deepEqual(result.entries, [{ id: 6, kind: "pi.user" }]);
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
