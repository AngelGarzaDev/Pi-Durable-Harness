// Cached transcript blocks (public/block-cache.js). Pure, so it can be unit-tested without a browser:
// the transcript reuses a rendered entry box or run while its content signature is unchanged, instead
// of rebuilding every block on each view.

// A block's identity for reuse: the JSON of the inputs its builder renders from.
export function blockSignature(value) {
	return JSON.stringify(value);
}

// One cache of rendered blocks by key. get returns the cached node when the signature still matches,
// otherwise it builds a fresh node, stores it under the key, and returns it.
export function createBlockCache() {
	const blocks = new Map();
	return {
		get(key, signature, build) {
			const cached = blocks.get(key);
			if (cached && cached.signature === signature) return cached.node;
			const node = build();
			blocks.set(key, { signature, node });
			return node;
		},
		prune(keepSet) {
			const keep = keepSet instanceof Set ? keepSet : new Set(keepSet ?? []);
			for (const key of [...blocks.keys()]) {
				if (!keep.has(key)) blocks.delete(key);
			}
		},
		clear() {
			blocks.clear();
		},
		has(key) {
			return blocks.has(key);
		},
		get size() {
			return blocks.size;
		},
	};
}
