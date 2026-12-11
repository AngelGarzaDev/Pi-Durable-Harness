import { test } from "node:test";
import assert from "node:assert/strict";
import { blockSignature, createBlockCache } from "../public/block-cache.js";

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

test("blockSignature is equal for equal values and different for different values", () => {
	assert.equal(blockSignature({ a: 1, b: [1, 2] }), blockSignature({ a: 1, b: [1, 2] }));
	assert.equal(blockSignature("hi"), blockSignature("hi"));
	assert.equal(blockSignature(null), blockSignature(null));
	assert.notEqual(blockSignature({ a: 1 }), blockSignature({ a: 2 }));
	assert.notEqual(blockSignature({ a: 1 }), blockSignature({ b: 1 }));
	assert.notEqual(blockSignature([1, 2]), blockSignature([2, 1]));
	assert.notEqual(blockSignature({ text: "hi" }), blockSignature({ text: "hi", extra: true }));
});
