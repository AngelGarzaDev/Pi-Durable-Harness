// LIVE-STREAM LS-3: live-view model units + source pins for the app.js render
// hook (one live block after flushRun, before reconcile), hand-over gate, and
// Show-mode CSS. DOM behavior itself is covered at the store level in
// view-patch-store.test.ts (live clears in the same patch as the committed entry).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { liveBlocksOf, liveSignature } from "../public/views/live-view.js";

const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const liveViewJs = readFileSync(new URL("../public/views/live-view.js", import.meta.url), "utf8");
const appCss = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");

test("liveBlocksOf maps thinking (with line count/redacted) and text (Writing… note)", () => {
	assert.deepEqual(liveBlocksOf(null), []);
	assert.deepEqual(liveBlocksOf(undefined), []);
	assert.deepEqual(
		liveBlocksOf({
			key: "k1",
			blocks: [
				{ kind: "thinking", text: "one\ntwo\nthree" },
				{ kind: "thinking", text: "hidden", redacted: true },
				{ kind: "text", text: "hello" },
				{ kind: "bogus", text: "skip me" },
			],
		}),
		[
			{ kind: "thinking", text: "one\ntwo\nthree", redacted: false, lines: 3 },
			{ kind: "thinking", text: "hidden", redacted: true, lines: 1 },
			{ kind: "note", heading: "Writing…", text: "hello" },
		],
	);
});

test("liveBlocksOf skips empty blocks (no zero-line Thinking flash) but keeps redacted markers", () => {
	assert.deepEqual(
		liveBlocksOf({
			key: "k",
			blocks: [
				{ kind: "thinking", text: "" },
				{ kind: "text", text: "" },
				{ kind: "thinking", text: "", redacted: true },
				{ kind: "text", text: "hi" },
			],
		}),
		[
			{ kind: "thinking", text: "", redacted: true, lines: 0 },
			{ kind: "note", heading: "Writing…", text: "hi" },
		],
	);
});

test("liveSignature changes on growth and on key change, stable otherwise", () => {
	const a = { key: "k1", blocks: [{ kind: "thinking", text: "abc" }] };
	const grown = { key: "k1", blocks: [{ kind: "thinking", text: "abcdef" }] };
	const otherKey = { key: "k2", blocks: [{ kind: "thinking", text: "abc" }] };
	assert.equal(liveSignature(a), liveSignature({ key: "k1", blocks: [{ kind: "thinking", text: "abc" }] }));
	assert.notEqual(liveSignature(a), liveSignature(grown));
	assert.notEqual(liveSignature(a), liveSignature(otherKey));
	assert.equal(liveSignature(null), "");
});

test("app.js renders the live block after flushRun and before reconcileChildren", () => {
	const renderAt = appJs.indexOf("function render(entries, conversationId, versions)");
	assert.ok(renderAt >= 0, "render() found");
	const slice = appJs.slice(renderAt);
	const flushAt = slice.indexOf("flushRun();");
	const liveAt = slice.indexOf("blockCache.get(liveKey");
	const reconcileAt = slice.indexOf("reconcileChildren(out, ordered)");
	assert.ok(flushAt >= 0 && liveAt > flushAt, "live block is requested after flushRun()");
	assert.ok(reconcileAt > liveAt, "live block is pushed before reconcileChildren");
	assert.ok(slice.includes("viewPatchStore.conversationId === conversationId"), "live block is scoped to the rendered conversation");
	assert.ok(slice.includes("live:`${conversationId}`") || slice.includes("`live:${conversationId}:${liveNow.key}`"), "live cache key is live:<conversationId>:<key>");
});

test("app.js builds the live block open (thinking) with the Writing… markdown note", () => {
	const builderAt = appJs.indexOf("function buildLiveBlock(live)");
	assert.ok(builderAt >= 0, "buildLiveBlock found");
	const builder = appJs.slice(builderAt, appJs.indexOf("function render(", builderAt));
	assert.match(builder, /det\.open = true/, "live thinking details start open like committed thinking");
	// ALIGN-FIX flip (same-strength): the live sections build through the shared
	// kindRow helper (icon span + ONE .kind-body) instead of hand-appending an
	// unwrapped body into the grid row.
	assert.ok(builder.includes('kindRow("thinking", det)'), "live thinking wraps its details in .kind-body via kindRow");
	assert.ok(builder.includes('kindRow("note", role, body)'), "live note wraps role+body in .kind-body via kindRow");
	assert.doesNotMatch(builder, /append\(kindSpan, (role|det)\)/, "no unwrapped live body is appended to the grid row (ALIGN-FIX)");
	assert.ok(builder.includes("renderMarkdown(b.text)"), "live text goes through the shared markdown renderer");
	assert.ok(liveViewJs.includes("Writing…"), "the text block heading is Writing…");
});

test("app.js wires live through applyFull and the liveChanged render gate", () => {
	assert.ok(appJs.includes("views/live-view.js"), "app.js imports the live view model");
	assert.ok(appJs.includes("msg.live ?? null"), "full views hand their live value to the store");
	assert.ok(appJs.includes("applied.liveChanged"), "live-only patches render past the changed gate");
});

test("Show modes hide the live wrapper outside Everything via kind classes", () => {
	assert.match(appCss, /\.entry\.live-entry \{/, "live entry spacing rule exists");
	assert.ok(appCss.includes("#transcript.show-conversation .live-entry"), "conversation mode hides the live block");
	assert.ok(appCss.includes("#transcript.show-problems .live-entry"), "problems mode hides the live block");
});
