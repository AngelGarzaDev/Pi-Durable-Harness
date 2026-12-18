import { test } from "node:test";
import assert from "node:assert/strict";
import { blockSignature, createBlockCache, reconcileChildren } from "../public/block-cache.js";

// A fake block builder: every build makes a fresh node object and counts how often it ran.
function fakeBuilder() {
	let builds = 0;
	return {
		build: () => {
			builds += 1;
			return { id: builds };
		},
		builds: () => builds,
	};
}

test("a cache miss builds once and stores the node", () => {
	const cache = createBlockCache();
	const fake = fakeBuilder();
	const node = cache.get("entry:1", blockSignature({ text: "hi" }), fake.build);
	assert.deepEqual(node, { id: 1 });
	assert.equal(fake.builds(), 1);
	assert.equal(cache.has("entry:1"), true);
	assert.equal(cache.size, 1);
});

test("the same key and signature reuse the identical node without rebuilding", () => {
	const cache = createBlockCache();
	const fake = fakeBuilder();
	const signature = blockSignature({ kind: "pi.user", contentItems: [{ cls: "user", text: "hi" }] });
	const first = cache.get("entry:1", signature, fake.build);
	const second = cache.get("entry:1", signature, fake.build);
	assert.equal(second, first);
	assert.equal(fake.builds(), 1);
	assert.equal(cache.size, 1);
});

test("a changed signature rebuilds and replaces the cached node", () => {
	const cache = createBlockCache();
	const fake = fakeBuilder();
	const first = cache.get("entry:1", blockSignature({ text: "hi" }), fake.build);
	const second = cache.get("entry:1", blockSignature({ text: "changed" }), fake.build);
	assert.notEqual(second, first);
	assert.deepEqual(second, { id: 2 });
	assert.equal(fake.builds(), 2);
	assert.equal(cache.size, 1);
	// The replacement is the one reused for the new signature.
	assert.equal(cache.get("entry:1", blockSignature({ text: "changed" }), fake.build), second);
	assert.equal(fake.builds(), 2);
});

test("different keys are cached independently", () => {
	const cache = createBlockCache();
	const fake = fakeBuilder();
	const signature = blockSignature({ text: "same" });
	const a = cache.get("entry:1", signature, fake.build);
	const b = cache.get("entry:2", signature, fake.build);
	assert.notEqual(a, b);
	assert.equal(fake.builds(), 2);
	assert.equal(cache.size, 2);
	assert.equal(cache.get("entry:1", signature, fake.build), a);
	assert.equal(cache.get("entry:2", signature, fake.build), b);
	assert.equal(fake.builds(), 2);
});

test("prune keeps used keys and drops unused ones, so a pruned key rebuilds even with the same signature", () => {
	const cache = createBlockCache();
	const fake = fakeBuilder();
	const signature = blockSignature({ text: "hi" });
	const used = cache.get("entry:1", signature, fake.build);
	cache.get("entry:2", signature, fake.build);
	assert.equal(cache.size, 2);
	cache.prune(new Set(["entry:1"]));
	assert.equal(cache.size, 1);
	assert.equal(cache.has("entry:1"), true);
	assert.equal(cache.has("entry:2"), false);
	assert.equal(cache.get("entry:1", signature, fake.build), used);
	assert.equal(fake.builds(), 2);
	const rebuilt = cache.get("entry:2", signature, fake.build);
	assert.notEqual(rebuilt, used);
	assert.equal(fake.builds(), 3);
	cache.prune(new Set());
	assert.equal(cache.size, 0);
	assert.equal(cache.has("entry:1"), false);
});

test("clear empties the cache and the next get rebuilds", () => {
	const cache = createBlockCache();
	const fake = fakeBuilder();
	const signature = blockSignature({ text: "hi" });
	const first = cache.get("entry:1", signature, fake.build);
	cache.get("run:1", signature, fake.build);
	assert.equal(cache.size, 2);
	cache.clear();
	assert.equal(cache.size, 0);
	assert.equal(cache.has("entry:1"), false);
	assert.equal(cache.has("run:1"), false);
	const rebuilt = cache.get("entry:1", signature, fake.build);
	assert.notEqual(rebuilt, first);
	assert.equal(fake.builds(), 3);
	assert.equal(cache.size, 1);
});

test("a throwing builder is isolated: get returns null, stores nothing, and a retry can succeed", () => {
	const cache = createBlockCache();
	const good = fakeBuilder();
	const kept = cache.get("entry:1", "s1", good.build);
	const warnings: unknown[][] = [];
	const realWarn = console.warn;
	console.warn = (...args: unknown[]) => { warnings.push(args); };
	try {
		const node = cache.get("entry:2", "s2", () => { throw new TypeError("boom"); });
		assert.equal(node, null);
	} finally {
		console.warn = realWarn;
	}
	assert.equal(warnings.length, 1, "the failure is logged once");
	assert.equal(warnings[0][1], "entry:2", "the log names the failing block key");
	assert.equal(cache.has("entry:2"), false, "nothing is cached for the failed block");
	assert.equal(cache.size, 1);
	assert.equal(cache.get("entry:1", "s1", good.build), kept, "other blocks are unaffected");
	const retried = cache.get("entry:2", "s2", good.build);
	assert.deepEqual(retried, { id: 2 });
	assert.equal(cache.has("entry:2"), true);
});

test("has and size track gets, replacements, prunes and clears", () => {
	const cache = createBlockCache();
	const fake = fakeBuilder();
	assert.equal(cache.size, 0);
	assert.equal(cache.has("entry:1"), false);
	cache.get("entry:1", blockSignature(1), fake.build);
	assert.equal(cache.size, 1);
	assert.equal(cache.has("entry:1"), true);
	cache.get("entry:1", blockSignature(2), fake.build);
	assert.equal(cache.size, 1);
	cache.get("run:1", blockSignature(1), fake.build);
	assert.equal(cache.size, 2);
	cache.prune(new Set(["run:1"]));
	assert.equal(cache.size, 1);
	assert.equal(cache.has("entry:1"), false);
	assert.equal(cache.has("run:1"), true);
	cache.clear();
	assert.equal(cache.size, 0);
	assert.equal(cache.has("run:1"), false);
});

// Minimal fake DOM for reconcileChildren: real append/insert/remove/nextSibling semantics,
// recording every insertBefore so a test can prove an in-place node was never moved (moving a
// node is what collapses the browser text selection inside it).
class FakeNode {
	name: string;
	children: FakeNode[] = [];
	parent: FakeNode | null = null;
	ops: { node: FakeNode; moved: boolean }[] = [];
	constructor(name: string) {
		this.name = name;
	}
	get firstChild(): FakeNode | null {
		return this.children[0] ?? null;
	}
	get childNodes(): FakeNode[] {
		return this.children;
	}
	get nextSibling(): FakeNode | null {
		if (!this.parent) return null;
		return this.parent.children[this.parent.children.indexOf(this) + 1] ?? null;
	}
	appendChild(node: FakeNode): FakeNode {
		return this.insertBefore(node, null);
	}
	insertBefore(node: FakeNode, ref: FakeNode | null): FakeNode {
		const moved = node.parent === this;
		if (node.parent) node.remove();
		const at = ref ? this.children.indexOf(ref) : this.children.length;
		this.children.splice(at, 0, node);
		node.parent = this;
		this.ops.push({ node, moved });
		return node;
	}
	remove(): void {
		if (!this.parent) return;
		this.parent.children.splice(this.parent.children.indexOf(this), 1);
		this.parent = null;
	}
}

function fakeContainer(...names: string[]) {
	const box = new FakeNode("root");
	const nodes = names.map((n) => new FakeNode(n));
	for (const n of nodes) box.appendChild(n);
	box.ops.length = 0; // setup appends do not count as moves under test
	return { box, nodes, names: () => box.children.map((c) => c.name), moved: () => box.ops.filter((o) => o.moved).map((o) => o.node.name), inserted: () => box.ops.map((o) => o.node.name) };
}

test("reconcileChildren leaves an unchanged order completely untouched (selection survives)", () => {
	const { box, nodes, names, inserted } = fakeContainer("a", "b");
	reconcileChildren(box, nodes);
	assert.deepEqual(names(), ["a", "b"]);
	assert.deepEqual(inserted(), [], "no node is re-inserted when nothing changed");
});

test("reconcileChildren append-only: existing blocks are not moved when a new block lands at the end", () => {
	const { box, nodes, names, moved, inserted } = fakeContainer("a", "b");
	const c = new FakeNode("c");
	reconcileChildren(box, [...nodes, c]);
	assert.deepEqual(names(), ["a", "b", "c"]);
	assert.deepEqual(moved(), [], "the agent-action append must not move the highlighted blocks");
	assert.deepEqual(inserted(), ["c"]);
});

test("reconcileChildren inserts in the middle without moving its neighbours", () => {
	const { box, nodes, names, moved, inserted } = fakeContainer("a", "c");
	const b = new FakeNode("b");
	reconcileChildren(box, [nodes[0]!, b, nodes[1]!]);
	assert.deepEqual(names(), ["a", "b", "c"]);
	assert.deepEqual(moved(), []);
	assert.deepEqual(inserted(), ["b"]);
});

test("reconcileChildren removes stale children and leaves the survivors in place", () => {
	const { box, nodes, names, moved } = fakeContainer("a", "x", "b");
	reconcileChildren(box, [nodes[0]!, nodes[2]!]);
	assert.deepEqual(names(), ["a", "b"]);
	assert.equal(nodes[1]!.parent, null, "the stale child is detached");
	assert.deepEqual(moved(), []);
});

test("reconcileChildren on reorder moves only the misplaced node", () => {
	const { box, nodes, names, moved } = fakeContainer("a", "b", "c");
	reconcileChildren(box, [nodes[2]!, nodes[0]!, nodes[1]!]);
	assert.deepEqual(names(), ["c", "a", "b"]);
	assert.deepEqual(moved(), ["c"], "a and b stay put; only the out-of-place block moves");
});

test("reconcileChildren builds into an empty container", () => {
	const { box, names } = fakeContainer();
	const a = new FakeNode("a");
	const b = new FakeNode("b");
	reconcileChildren(box, [a, b]);
	assert.deepEqual(names(), ["a", "b"]);
});

test("reconcileChildren removes a non-wanted leading node so the cursor is not stale", () => {
	const { box, nodes, names } = fakeContainer("t", "a");
	reconcileChildren(box, [nodes[1]!]);
	assert.deepEqual(names(), ["a"]);
});

test("blockSignature is equal for equal values and different for different values", () => {
	assert.equal(blockSignature({ a: 1, b: [1, 2] }), blockSignature({ a: 1, b: [1, 2] }));
	assert.equal(blockSignature("hi"), blockSignature("hi"));
	assert.equal(blockSignature(null), blockSignature(null));
	assert.notEqual(blockSignature({ a: 1 }), blockSignature({ a: 2 }));
	assert.notEqual(blockSignature({ a: 1 }), blockSignature({ b: 1 }));
	assert.notEqual(blockSignature([1, 2]), blockSignature([2, 1]));
	assert.notEqual(blockSignature({ text: "hi" }), blockSignature({ text: "hi", extra: true }));
});
