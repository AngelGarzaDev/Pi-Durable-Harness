import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const stateJs = readFileSync(new URL("../public/state.js", import.meta.url), "utf8");

test("render no longer clears the transcript wholesale", () => {
	assert.doesNotMatch(app, /out\.textContent\s*=\s*""/, "the transcript is reconciled block by block, not cleared");
	assert.doesNotMatch(app, /out\.textContent\s*=\s*''/);
	assert.ok(app.includes("function render(entries, conversationId, versions)"), "render takes entries, the conversation id and aligned store versions (E-followup flip, same-strength)");
});

test("app.js imports the block cache and routes entries and runs through it", () => {
	assert.ok(
		app.includes('import { blockSignature, reconcileChildren } from "./block-cache.js";'),
		"block-cache helpers are imported next to the other public modules (FO T2 flip 2026-12-18: createBlockCache itself is owned by state.js, pinned below)",
	);
		// PR7-3 flip (same-strength): declaration moved app.js -> state.js; assert reads state.js text.
	assert.ok(stateJs.includes("const blockCache = createBlockCache();"), "one module-level block cache (state.js)");
	assert.ok(app.includes("blockCache.get("), "blocks are obtained through the cache");
	assert.ok(app.includes("`entry:${e.id ?? entryIndex}`"), "entry boxes are keyed by entry id, with an index fallback");
	assert.ok(app.includes("`run:${flushing[0].key}`"), "runs are keyed by their first tool item key");
	assert.ok(
		app.includes("const sig = useVersions ? flushing.map((it, i) => `${it.key}@${flushingVers[i]}`).join(\",\") : blockSignature(flushing);"),
		"runs sign by ordered tool-item key@entry-version tuples when versions align, else the legacy pending-items signature (E-followup flip, same-strength)",
	);
	assert.ok(
		app.includes("blockCache.get(key, sig, () => renderRun(flushing))"),
		"runs reuse renderRun through the cache",
	);
	assert.ok(
		app.includes("blockSignature({ id: e.id ?? null, ver, kind: e.kind ?? null, actions: showActions, endsWithTool: Boolean(list.at(-1).key) })"),
		"entry boxes sign by id+version+kind+actions+endsWithTool when versions align (E-followup flip, same-strength)",
	);
	assert.ok(
		app.includes("blockSignature({ kind: e.kind ?? null, actions: showActions, endsWithTool: Boolean(list.at(-1).key), contentItems })"),
		"the legacy content-items signature remains the fallback when versions are missing or misaligned",
	);
});

test("render reconciles ordered blocks and prunes the cache to the used keys", () => {
	assert.ok(app.includes("const ordered = [];"), "blocks are collected in display order");
	assert.ok(app.includes("reconcileChildren(out, ordered);"), "ordered blocks are reconciled in place: stale children drop, in-place blocks are not moved");
	assert.doesNotMatch(app, /for \(const node of ordered\) out\.appendChild\(node\);/, "render no longer re-appends every block (moving a node collapses the text selection inside it)");
	assert.ok(app.includes("blockCache.prune(usedKeys);"), "the cache is pruned to the blocks still shown");
});

test("the cache is cleared when the conversation changes, and handleMessage passes the id", () => {
	assert.match(
		app,
		// PR7-3 flip: blockCacheConversationId is appState.* now.
		/conversationId !== undefined && conversationId !== null && conversationId !== appState\.blockCacheConversationId\) \{\s*blockCache\.clear\(\);/,
		"a changed conversation id clears the cache before rendering",
	);
	assert.ok(app.includes("blockCache.clear();"), "the cache clear is present");
	assert.ok(
		// Arch E2 flip (same-strength): renders go through renderViewEntries over patch-store entries.
		app.includes("renderViewEntries(applied.entries, msg.conversationId, applied.versions);"),
		"handleMessage passes msg.conversationId into renderViewEntries over store entries",
	);
	assert.ok(app.includes("if (applied.changed || applied.liveChanged) renderViewEntries(applied.entries, msg.conversationId, applied.versions);"), "the patch arm renders when entries changed or the live partial changed (Arch E2 strengthening, LS-2 flip)");
});

test("scroll save and restore and the pinned tool-row strings are unchanged", () => {
	assert.ok(app.includes("const top = out.scrollTop;"), "scroll position is saved at the start of render");
	assert.ok(app.includes('out.scrollTo({ top, behavior: "instant" })'), "scroll position is restored at the end of render");
	assert.ok(app.includes("function renderToolRow("), "renderToolRow exists");
	assert.ok(app.includes("row.className = `tool ${it.cls} ${kindClass(it.kind)}`"), "tool rows keep their class template");
	assert.ok(app.includes('"Branch from here"'), "the branch action keeps its label");
});
