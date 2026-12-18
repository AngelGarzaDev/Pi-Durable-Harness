// Cached transcript blocks (public/block-cache.js). Pure, so it can be unit-tested without a browser:
// the transcript reuses a rendered entry box or run while its content signature is unchanged, instead
// of rebuilding every block on each view.

// Reconcile a container's children with the desired ordered nodes WITHOUT moving nodes that are
// already in place: re-inserting an in-place node (appendChild/insertBefore) removes and reinserts
// it, which collapses the browser Selection inside it — the highlight died on every agent action
// while the transcript re-rendered. Stale children are removed first; then walk the desired order
// with a cursor at the next expected child, inserting/moving only nodes not already there.
export function reconcileChildren(container, ordered) {
	const wanted = new Set(ordered);
	// childNodes, not children: a stray text/comment anchor is not an element child, and
	// leaving it in place makes the firstChild cursor below stale.
	for (const child of [...(container.childNodes ?? container.children)]) if (!wanted.has(child)) child.remove();
	let cursor = container.firstChild;
	for (const node of ordered) {
		if (cursor === node) {
			cursor = node.nextSibling;
			continue;
		}
		container.insertBefore(node, cursor);
	}
}

// A block's identity for reuse: the JSON of the inputs its builder renders from.
export function blockSignature(value) {
	return JSON.stringify(value);
}

// One cache of rendered blocks by key. get returns the cached node when the signature still matches,
// otherwise it builds a fresh node, stores it under the key, and returns it. A builder that throws
// is isolated: get logs and returns null (storing nothing, so the next render retries), letting the
// caller skip that one block instead of losing the whole transcript reconcile/prune/scroll pass.
export function createBlockCache() {
	const blocks = new Map();
	return {
		get(key, signature, build) {
			const cached = blocks.get(key);
			if (cached && cached.signature === signature) return cached.node;
			let node;
			try {
				node = build();
			} catch (err) {
				console.warn("block build failed, skipping block:", key, err);
				return null;
			}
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
