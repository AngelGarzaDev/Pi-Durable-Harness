// Client patch store (Arch E1): reconstructs the entries list from a full view
// followed by view patches, so render() keeps receiving one plain entries array.
// Pure and DOM-free like block-cache.js; E2 wires it into app.js/state.js.
//
// Protocol (server side: src/ws/view-patch.ts): a full view carries the current
// per-chat seq; each patch carries baseSeq (the seq it builds on) and seq = baseSeq + 1,
// the appended entries, and any dropped entry ids (the watch window's drop-oldest
// splice). Entries are immutable per id on the server, so appends dedupe by id — a
// joiner full view can already contain tail entries a later patch appends again.
//
// Transcript retention (PLAN LE2): entries() is the contiguous transcript the
// browser holds, in two segments — a held-earlier segment (entries the window
// has dropped, retained instead of deleted, followed by pages fetched with
// prependEarlier) immediately before the current window segment. A wholesale
// applyFull rebaseline clears the held segment, so the held part is always the
// window's immediate predecessor segment and no unseen-gap hole can form
// (after a resync the caller simply pages earlier again). Pi Durable's own
// ConversationTranscript keeps dropped entries the same way.
//
// Any discontinuity (wrong conversation, patch before a full baseline, baseSeq/seq
// mismatch, id-less patch entry) is a gap: the store marks itself stale and refuses
// further patches until applyFull resyncs it. The caller sends throttled resync requests while
// stale and skips rendering until the full view lands.

function entryKey(entry) {
	if (typeof entry !== "object" || entry === null) return undefined;
	const id = entry.id;
	return typeof id === "string" || typeof id === "number" ? String(id) : undefined;
}

export function createViewPatchStore() {
	let conversationId = null;
	let seq = null;
	let stale = false;
	let ids = []; // current window segment keys, oldest first
	let heldIds = []; // held-earlier segment keys immediately before the window
	let byId = new Map();
	let generation = 0; // bumped on every applyFull/reset rebaseline (reviewer M1)

	function currentEntries() {
		return [...heldIds, ...ids].map((id) => byId.get(id));
	}

	function oldestEntryId() {
		const first = heldIds[0] ?? ids[0];
		return first === undefined ? undefined : byId.get(first)?.id;
	}

	return {
		get conversationId() {
			return conversationId;
		},
		get seq() {
			return seq;
		},
		get stale() {
			return stale;
		},
		entries() {
			return currentEntries();
		},
		oldestId() {
			return oldestEntryId();
		},
		generation() {
			return generation;
		},
		applyFull(nextConversationId, fullSeq, entries) {
			conversationId = nextConversationId;
			seq = fullSeq;
			stale = false;
			generation++;
			ids = [];
			heldIds = [];
			byId = new Map();
			(entries ?? []).forEach((entry, index) => {
				const key = entryKey(entry) ?? `#${index}`;
				if (byId.has(key)) return;
				byId.set(key, entry);
				ids.push(key);
			});
			return { entries: currentEntries(), changed: true };
		},
		applyPatch(patch) {
			const gap = () => {
				stale = true;
				return { gap: true };
			};
			if (stale || conversationId === null || seq === null) return gap();
			if (!patch || patch.conversationId !== conversationId) return gap();
			if (patch.baseSeq !== seq || patch.seq !== seq + 1) return gap();
			const added = patch.entries ?? [];
			// Validate every appended entry before mutating anything.
			const addedKeys = [];
			for (const entry of added) {
				const key = entryKey(entry);
				if (key === undefined) return gap();
				addedKeys.push(key);
			}
			let changed = false;
			const dropped = new Set((patch.droppedIds ?? []).map((id) => String(id)));
			if (dropped.size > 0) {
				// PLAN LE2: window-dropped entries move to the held-earlier segment
				// (retained in order, still in byId) instead of being deleted, so
				// the transcript the reader has seen stays scrollable. The joined
				// list is unchanged by the move alone, so `changed` is not set.
				const kept = [];
				for (const id of ids) {
					if (dropped.has(id)) heldIds.push(id);
					else kept.push(id);
				}
				ids = kept;
			}
			added.forEach((entry, index) => {
				const key = addedKeys[index];
				if (byId.has(key)) return;
				byId.set(key, entry);
				ids.push(key);
				changed = true;
			});
			seq = patch.seq;
			return { entries: currentEntries(), changed };
		},
		prependEarlier(entries, expectedGeneration) {
			// PLAN LE2: one fetched page (ascending, all older than the oldest held
			// entry — the server guarantees this by the cursor it was asked with)
			// joins the front of the held-earlier segment. Dedupes against every
			// held id and within the page; a malformed page (non-array, id-less
			// entry) mutates nothing. While stale or unbaselined the page is
			// refused (changed: false): a full resync rebaselines first, and the
			// caller pages earlier again from the new oldest entry.
			const refused = { entries: currentEntries(), changed: false };
			if (stale || conversationId === null || seq === null) return refused;
			// Generation guard (reviewer M1): a page fetched against an older baseline
			// (a full resync landed while it was in flight) is refused — prepending it
			// below the new window would open a silent unseen-gap hole.
			if (expectedGeneration !== undefined && expectedGeneration !== generation) return refused;
			if (!Array.isArray(entries)) return refused;
			const freshKeys = [];
			const fresh = [];
			const seen = new Set();
			const oldest = oldestEntryId();
			for (const entry of entries) {
				const key = entryKey(entry);
				if (key === undefined) return refused;
				if (byId.has(key) || seen.has(key)) continue;
				// Numeric-id guard: a fresh entry at/after the oldest held id cannot
				// belong at the front (that would be a middle/gap entry, not an
				// earlier page), so it is skipped rather than mis-ordered.
				if (typeof oldest === "number" && typeof entry.id === "number" && entry.id >= oldest) continue;
				seen.add(key);
				freshKeys.push(key);
				fresh.push(entry);
			}
			if (fresh.length === 0) return refused;
			fresh.forEach((entry, index) => byId.set(freshKeys[index], entry));
			heldIds = [...freshKeys, ...heldIds];
			return { entries: currentEntries(), changed: true };
		},
		reset() {
			conversationId = null;
			seq = null;
			stale = false;
			generation++;
			ids = [];
			heldIds = [];
			byId = new Map();
		},
	};
}
