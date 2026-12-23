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
//
// Arch E-followup: the store also tracks a per-entry version (first-seen order per
// id within the current conversation). render() uses id+version signatures instead
// of JSON-stringifying entry content; a full re-parse (new objects, same ids) keeps
// the version, so unchanged entries reuse their cached DOM blocks. Versions are
// parallel to entries() — ids/entries and versions always align.

function entryKey(entry) {
	if (typeof entry !== "object" || entry === null) return undefined;
	const id = entry.id;
	return typeof id === "string" || typeof id === "number" ? String(id) : undefined;
}

// LIVE-STREAM (LS-2): validate/clone a live partial from the wire. Returns null for an absent
// value, undefined for a malformed one (callers decide: full views degrade to null, patch
// resets are a gap). Blocks are copied so later appends never mutate the caller's object.
function cloneLive(value) {
	if (value === null || value === undefined) return null;
	if (typeof value !== "object" || typeof value.key !== "string" || !Array.isArray(value.blocks)) return undefined;
	const blocks = [];
	for (const b of value.blocks) {
		if (!b || typeof b !== "object" || (b.kind !== "thinking" && b.kind !== "text") || typeof b.text !== "string") return undefined;
		blocks.push(b.redacted === true ? { kind: b.kind, text: b.text, redacted: true } : { kind: b.kind, text: b.text });
	}
	return { key: value.key, blocks };
}

export function createViewPatchStore() {
	let conversationId = null;
	let seq = null;
	let stale = false;
	let ids = []; // current window segment keys, oldest first
	let heldIds = []; // held-earlier segment keys immediately before the window
	let byId = new Map();
	let generation = 0; // bumped on every applyFull/reset rebaseline (reviewer M1)
	let versionByKey = new Map();
	const versionByObject = new WeakMap();
	let versionCounter = 0;
	let live = null; // LIVE-STREAM: last applied live partial beside entries (LS-2/LS-3).

	function currentEntries() {
		return [...heldIds, ...ids].map((id) => byId.get(id));
	}

	function oldestEntryId() {
		const first = heldIds[0] ?? ids[0];
		return first === undefined ? undefined : byId.get(first)?.id;
	}

	function versionFor(key, entry, fresh) {
		if (!fresh && entry && typeof entry === "object") {
			const seen = versionByObject.get(entry);
			if (seen !== undefined) {
				versionByKey.set(key, seen);
				return seen;
			}
		}
		if (!fresh && versionByKey.has(key)) return versionByKey.get(key);
		const version = ++versionCounter;
		versionByKey.set(key, version);
		if (entry && typeof entry === "object") versionByObject.set(entry, version);
		return version;
	}

	function currentVersions() {
		return ids.map((id) => versionByKey.get(id));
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
		live() {
			return live;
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
		applyFull(nextConversationId, fullSeq, entries, liveValue) {
			// Validate before mutating anything: a malformed full view (non-array entries,
			// non-integer seq) must not throw halfway through the rebaseline or leave a
			// half-mutated store. A bad seq becomes null, which refuses patches (gap) until
			// the next well-formed full lands. Non-array entries are a gap too (reviewer
			// LOW-1): for the same conversation keep the last-good entries and mark stale so
			// the caller resyncs, instead of silently blanking the transcript; a different
			// conversation has no last-good entries to keep, so it rebaselines to empty.
			const safeSeq = Number.isInteger(fullSeq) ? fullSeq : null;
			if (!Array.isArray(entries)) {
				if (nextConversationId !== conversationId) {
					versionByKey = new Map();
					conversationId = nextConversationId;
					seq = safeSeq;
					ids = [];
					byId = new Map();
					// The previous conversation's live partial must not render under the new one.
					live = null;
				}
				stale = true;
				return { gap: true, entries: currentEntries(), versions: currentVersions(), changed: false };
			}
			const list = entries;
			if (nextConversationId !== conversationId) {
				// Versions stay monotonic across conversations (no counter reset): the render
				// cache keys do not include the conversation, so a restarted counter could
				// collide with a cached block from the previous conversation.
				versionByKey = new Map();
			}
			conversationId = nextConversationId;
			seq = safeSeq;
			stale = false;
			live = cloneLive(liveValue) ?? null;
			generation++;
			ids = [];
			heldIds = [];
			byId = new Map();
			list.forEach((entry, index) => {
				const key = entryKey(entry) ?? `#${index}`;
				if (byId.has(key)) return;
				byId.set(key, entry);
				ids.push(key);
				versionFor(key, entry, entryKey(entry) === undefined);
			});
			// Versions of ids this full view no longer carries are dead weight (and an
			// unbounded leak over a long watch window): forget them. Ids still present
			// keep their version, so a re-parsed full view still reuses cached blocks.
			for (const key of [...versionByKey.keys()]) if (!byId.has(key)) versionByKey.delete(key);
			return { entries: currentEntries(), versions: currentVersions(), changed: true };
		},
		applyPatch(patch) {
			const gap = () => {
				stale = true;
				return { gap: true };
			};
			if (stale || conversationId === null || seq === null) return gap();
			if (!patch || patch.conversationId !== conversationId) return gap();
			if (patch.baseSeq !== seq || patch.seq !== seq + 1) return gap();
			// A malformed patch is a gap, never a throw: non-array entries/droppedIds
			// would otherwise blow up the iteration/.map below and abort the caller.
			if (patch.entries != null && !Array.isArray(patch.entries)) return gap();
			if (patch.droppedIds != null && !Array.isArray(patch.droppedIds)) return gap();
			const added = patch.entries ?? [];
			// Validate every appended entry before mutating anything.
			const addedKeys = [];
			for (const entry of added) {
				const key = entryKey(entry);
				if (key === undefined) return gap();
				addedKeys.push(key);
			}
			// LIVE-STREAM (LS-2): resolve the live delta against the stored partial before
			// mutating anything — a stale-key append is a gap like any other discontinuity,
			// and the caller resyncs for a full view carrying the whole live value.
			let liveChanged = false;
			let nextLive = live;
			const delta = patch.liveDelta;
			if (delta !== null && delta !== undefined) {
				if (typeof delta !== "object") return gap();
				if (delta.reset === true) {
					const cloned = cloneLive(delta.live);
					if (cloned === undefined) return gap();
					nextLive = cloned;
					liveChanged = JSON.stringify(nextLive) !== JSON.stringify(live);
				} else if (typeof delta.key === "string" && Array.isArray(delta.appends)) {
					if (!live || live.key !== delta.key) return gap();
					const blocks = live.blocks.map((b) => ({ ...b }));
					for (const ap of delta.appends) {
						if (!ap || typeof ap !== "object" || !Number.isInteger(ap.index) || ap.index < 0 || ap.index >= blocks.length || typeof ap.text !== "string") return gap();
						blocks[ap.index].text += ap.text;
					}
					if (delta.appends.length > 0) {
						nextLive = { key: live.key, blocks };
						liveChanged = true;
					}
				} else return gap();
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
				versionFor(key, entry, false);
				changed = true;
			});
			seq = patch.seq;
			live = nextLive;
			return { entries: currentEntries(), versions: currentVersions(), changed, liveChanged };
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
			live = null;
			stale = false;
			generation++;
			ids = [];
			heldIds = [];
			byId = new Map();
			versionByKey = new Map();
			// No versionCounter restart: the render block cache survives a socket
			// reset, so versions must stay monotonic across resets.
		},
	};
}
