// Client patch store (Arch E1): reconstructs the full entries list from a full view
// followed by view patches, so render() keeps receiving one plain entries array.
// Pure and DOM-free like block-cache.js; E2 wires it into app.js/state.js.
//
// Protocol (server side: src/ws/view-patch.ts): a full view carries the current
// per-chat seq; each patch carries baseSeq (the seq it builds on) and seq = baseSeq + 1,
// the appended entries, and any dropped entry ids (the watch window's drop-oldest
// splice). Entries are immutable per id on the server, so appends dedupe by id — a
// joiner full view can already contain tail entries a later patch appends again.
//
// Any discontinuity (wrong conversation, patch before a full baseline, baseSeq/seq
// mismatch, id-less patch entry) is a gap: the store marks itself stale and refuses
// further patches until applyFull resyncs it. The caller sends one resync request on
// the stale transition and skips rendering until the full view lands.

function entryKey(entry) {
	if (typeof entry !== "object" || entry === null) return undefined;
	const id = entry.id;
	return typeof id === "string" || typeof id === "number" ? String(id) : undefined;
}

export function createViewPatchStore() {
	let conversationId = null;
	let seq = null;
	let stale = false;
	let ids = [];
	let byId = new Map();

	function currentEntries() {
		return ids.map((id) => byId.get(id));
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
		applyFull(nextConversationId, fullSeq, entries) {
			conversationId = nextConversationId;
			seq = fullSeq;
			stale = false;
			ids = [];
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
				const kept = [];
				for (const id of ids) {
					if (dropped.has(id)) {
						byId.delete(id);
						changed = true;
					} else {
						kept.push(id);
					}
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
		reset() {
			conversationId = null;
			seq = null;
			stale = false;
			ids = [];
			byId = new Map();
		},
	};
}
