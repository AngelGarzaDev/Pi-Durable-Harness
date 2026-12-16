// Drag-selecting inside a code box must stay inside the box (2026-12-10 bug:
// "When I try to copy text from a code text box using click and drag, text from
// outside the code box is highlighted"). public/code-selection.js drives mouse
// drags that start in a code/tool box by hand and clamps the moving end to the
// box. These tests run the real module against a fake document whose caret
// points are ordered before -> box -> code text -> after.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error browser module, plain JS
import * as s from "../public/code-selection.js";

const root = join(import.meta.dirname, "..");

// --- Fake DOM ---------------------------------------------------------------
// Nodes are strings ("before" / "code" / "after") plus the box element itself.
// rank() gives every point a document-order position: before(0) < box start(1)
// < code text(2 + offset/100) < box end(3) < after(4).
const box: any = {
	childNodes: [{}],
	getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 50, width: 100, height: 50 }),
};
function rank(node: any, offset: number): number {
	if (node === box) return offset === 0 ? 1 : 3;
	if (node === "before") return 0 + offset / 100;
	if (node === "code") return 2 + offset / 100;
	if (node === "after") return 4 + offset / 100;
	throw new Error(`unknown node ${node}`);
}
const pt = (node: any, offset = 0) => ({ node, offset });

function fakeRange() {
	let start: any = null;
	return {
		setStart(node: any, offset: number) { start = pt(node, offset); this.startContainer = node; this.startOffset = offset; },
		setEnd(node: any, offset: number) { this.endContainer = node; this.endOffset = offset; },
		comparePoint(node: any, offset: number) {
			const d = rank(node, offset) - rank(start.node, start.offset);
			return d < 0 ? -1 : d > 0 ? 1 : 0;
		},
		startContainer: undefined as any, startOffset: 0, endContainer: undefined as any, endOffset: 0,
	};
}

function fakeDoc(pointAt: (x: number, y: number) => any) {
	const listeners = new Map<string, Set<Function>>();
	const selection: any = {
		ranges: [] as any[],
		removeAllRanges() { this.ranges = []; },
		addRange(r: any) { this.ranges.push(r); },
	};
	const doc: any = {
		selection,
		caretRangeFromPoint(x: number, y: number) {
			const p = pointAt(x, y);
			return p ? { startContainer: p.node, startOffset: p.offset } : null;
		},
		createRange: fakeRange,
		getSelection: () => selection,
		addEventListener(type: string, fn: Function) { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(fn); },
		removeEventListener(type: string, fn: Function) { listeners.get(type)?.delete(fn); },
		dispatch(type: string, e: any) { for (const fn of [...(listeners.get(type) ?? [])]) fn(e); },
		listenerCount: (type: string) => listeners.get(type)?.size ?? 0,
	};
	return doc;
}

function fakeRoot() {
	const handlers = new Map<string, Function>();
	return {
		addEventListener(type: string, fn: Function) { handlers.set(type, fn); },
		removeEventListener(type: string) { handlers.delete(type); },
		down(e: any) { handlers.get("pointerdown")?.(e); },
		hasDown: () => handlers.has("pointerdown"),
	};
}

const mouse = (over: any = {}) => ({
	pointerType: "mouse", button: 0, detail: 1, isPrimary: true, clientX: 10, clientY: 10,
	preventDefault() { (this as any).defaultPrevented = true; },
	...over,
});
const insideTarget = { closest: (sel: string) => (sel.includes(".md pre") ? box : null) };

// --- Pure pieces ------------------------------------------------------------

test("only a plain primary mouse press is confined", () => {
	assert.equal(s.isConfinedDragStart(mouse()), true);
	assert.equal(s.isConfinedDragStart(mouse({ detail: undefined })), true);
	assert.equal(s.isConfinedDragStart(mouse({ pointerType: "touch" })), false);
	assert.equal(s.isConfinedDragStart(mouse({ pointerType: "pen" })), false);
	assert.equal(s.isConfinedDragStart(mouse({ button: 2 })), false);
	assert.equal(s.isConfinedDragStart(mouse({ isPrimary: false })), false);
	assert.equal(s.isConfinedDragStart(mouse({ detail: 2 })), false, "double-click keeps native word select");
	assert.equal(s.isConfinedDragStart(mouse({ detail: 3 })), false, "triple-click keeps native line select");
	assert.equal(s.isConfinedDragStart(null), false);
});

test("caretPoint normalizes both browser caret APIs, and null when neither answers", () => {
	const rangeDoc: any = { caretRangeFromPoint: () => ({ startContainer: "code", startOffset: 3 }) };
	assert.deepEqual(s.caretPoint(rangeDoc, 1, 2), pt("code", 3));
	const posDoc: any = { caretPositionFromPoint: () => ({ offsetNode: "code", offset: 5 }) };
	assert.deepEqual(s.caretPoint(posDoc, 1, 2), pt("code", 5));
	// Chrome API present but no point there (scrollbar): fall through to null.
	assert.equal(s.caretPoint({ caretRangeFromPoint: () => null }, 1, 2), null);
	assert.equal(s.caretPoint({}, 1, 2), null);
});

test("points order in document order across the box boundary", () => {
	const doc = fakeDoc(() => null);
	assert.equal(s.comparePoints(doc, pt("before"), pt("code", 2)), -1);
	assert.equal(s.comparePoints(doc, pt("code", 2), pt("before")), 1);
	assert.equal(s.comparePoints(doc, pt("code", 2), pt("code", 2)), 0);
	assert.equal(s.comparePoints(doc, pt("code", 2), pt("code", 7)), -1);
	const bounds = s.boxBounds(box);
	assert.deepEqual(bounds.start, pt(box, 0));
	assert.deepEqual(bounds.end, pt(box, 1));
	assert.equal(s.pointInside(doc, pt("code", 4), bounds), true);
	assert.equal(s.pointInside(doc, pt("after"), bounds), false);
	assert.equal(s.pointInside(doc, pt("before"), bounds), false);
});

test("clampPoint pulls an outside drag point back to the nearer box boundary", () => {
	const doc = fakeDoc(() => null);
	const bounds = s.boxBounds(box);
	assert.deepEqual(s.clampPoint(doc, pt("after", 3), bounds), bounds.end);
	assert.deepEqual(s.clampPoint(doc, pt("before", 3), bounds), bounds.start);
	assert.deepEqual(s.clampPoint(doc, pt("code", 4), bounds), pt("code", 4));
});

test("rangeFromPoints orders a backwards drag (anchor after focus)", () => {
	const doc = fakeDoc(() => null);
	const r = s.rangeFromPoints(doc, pt("code", 9), pt("code", 2));
	assert.equal(r.startContainer, "code");
	assert.equal(r.startOffset, 2);
	assert.equal(r.endOffset, 9);
});

// --- The drag itself --------------------------------------------------------

test("a drag starting in the box never selects past the box end, even when the pointer overshoots", () => {
	// Pointer at x<50 is in the code, x>=50 is the text below the box; x>=200 is
	// past the box's right edge too, so the clamped-coord retry also lands below.
	const doc = fakeDoc((x) => (x < 50 ? pt("code", 2) : pt("after", 1)));
	const rootEl = fakeRoot();
	s.attachCodeSelection(rootEl, doc);
	rootEl.down(mouse({ target: insideTarget, clientX: 10, clientY: 10 }));
	doc.dispatch("pointermove", mouse({ clientX: 500, clientY: 500 }));
	const [range] = doc.selection.ranges;
	assert.equal(range.startContainer, "code");
	assert.equal(range.startOffset, 2);
	assert.equal(range.endContainer, box, "focus clamped to the box end, not the following text");
	assert.equal(doc.selection.ranges.length, 1);
});

test("a backwards overshoot clamps into the box (never the preceding text), and an inside move selects exactly to the caret", () => {
	const doc = fakeDoc((x, y) => (y < 0 ? pt("before", 2) : pt("code", x < 30 ? 1 : 3)));
	const rootEl = fakeRoot();
	s.attachCodeSelection(rootEl, doc);
	rootEl.down(mouse({ target: insideTarget, clientX: 40, clientY: 10 }));
	doc.dispatch("pointermove", mouse({ clientX: 40, clientY: 10 }));
	let [range] = doc.selection.ranges;
	assert.equal(range.startOffset, 3, "inside move: anchor-to-caret range");
	assert.equal(range.endOffset, 3);
	doc.dispatch("pointermove", mouse({ clientX: 5, clientY: -20 }));
	[range] = doc.selection.ranges;
	assert.equal(range.startContainer, "code", "backwards overshoot stops at the box's first line, not the preceding text");
	assert.equal(range.startOffset, 1);
	assert.equal(range.endContainer, "code");
	assert.equal(range.endOffset, 3);
});

test("overshooting right selects to the caret clamped into the box, not always to the box end", () => {
	// Raw coordinates past the box (x>=100) land on the following text, but the
	// same point clamped into the box rect is still code text: that point wins.
	const doc = fakeDoc((x) => (x >= 100 ? pt("after", 0) : pt("code", 6)));
	const rootEl = fakeRoot();
	s.attachCodeSelection(rootEl, doc);
	rootEl.down(mouse({ target: insideTarget, clientX: 10, clientY: 10 }));
	doc.dispatch("pointermove", mouse({ clientX: 500, clientY: 10 }));
	const [range] = doc.selection.ranges;
	assert.equal(range.endContainer, "code");
	assert.equal(range.endOffset, 6);
});

test("after pointerup the drag is over: later moves change nothing and listeners are removed", () => {
	const doc = fakeDoc(() => pt("code", 4));
	const rootEl = fakeRoot();
	const detach = s.attachCodeSelection(rootEl, doc);
	rootEl.down(mouse({ target: insideTarget }));
	assert.equal(doc.listenerCount("pointermove"), 1);
	doc.dispatch("pointerup", mouse());
	assert.equal(doc.listenerCount("pointermove"), 0);
	assert.equal(doc.listenerCount("pointerup"), 0);
	doc.dispatch("pointermove", mouse({ clientX: 90, clientY: 90 }));
	assert.equal(doc.selection.ranges.length, 1, "only the collapsed anchor range remains");
	detach();
	assert.equal(rootEl.hasDown(), false);
});

test("a mid-drag transcript re-render (streaming) ends the drag instead of selecting in a detached box", () => {
	const doc = fakeDoc(() => pt("code", 4));
	const rootEl = fakeRoot();
	s.attachCodeSelection(rootEl, doc);
	rootEl.down(mouse({ target: insideTarget }));
	(box as any).isConnected = false;
	try {
		doc.dispatch("pointermove", mouse({ clientX: 90, clientY: 90 }));
	} finally {
		delete (box as any).isConnected;
	}
	assert.equal(doc.listenerCount("pointermove"), 0, "drag listeners cleaned up");
	assert.equal(doc.selection.ranges.length, 1, "selection left as the collapsed anchor");
});

test("presses we do not own stay native: outside the box, touch, no caret point", () => {
	const doc = fakeDoc((x) => (x < 0 ? null : pt("code", 1)));
	const rootEl = fakeRoot();
	s.attachCodeSelection(rootEl, doc);

	const outside = mouse({ target: { closest: () => null } });
	rootEl.down(outside);
	assert.equal(outside.defaultPrevented, undefined, "drag from prose is untouched");
	assert.equal(doc.selection.ranges.length, 0);

	const touch = mouse({ target: insideTarget, pointerType: "touch" });
	rootEl.down(touch);
	assert.equal(touch.defaultPrevented, undefined, "touch keeps native selection");
	assert.equal(doc.selection.ranges.length, 0);

	const noCaret = mouse({ target: insideTarget, clientX: -5 }); // e.g. a scrollbar press
	rootEl.down(noCaret);
	assert.equal(noCaret.defaultPrevented, undefined, "without a caret point we do not preventDefault");
	assert.equal(doc.listenerCount("pointermove"), 0);
});

// --- Wiring -----------------------------------------------------------------

test("app.js attaches the confinement to the transcript and the module is served", () => {
	const app = readFileSync(join(root, "public/app.js"), "utf8");
	assert.match(app, /import \{ attachCodeSelection \} from "\.\/code-selection\.js"/);
	assert.match(app, /attachCodeSelection\(out\)/);
	const server = readFileSync(join(root, "src/server.ts"), "utf8");
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
});
