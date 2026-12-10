// Confined drag selection for code boxes (public/code-selection.js).
//
// Bug (2026-12-10): click-dragging inside a transcript code box highlighted text
// outside the box, because the box is ordinary selectable text and a native drag
// that overshoots the box edge simply extends the selection into the prose around
// it (and copies that too). So a mouse drag that *starts* inside a code/tool box
// is driven by hand here: the anchor caret is taken where the press lands, each
// move takes the caret under the pointer and clamps it to the box's boundary
// points, and the selection is rebuilt from those two points. The pointer may
// leave the box (or the transcript) freely; the selection never does.
//
// Only a plain primary mouse press is taken over. Touch/pen drags, double- and
// triple-clicks (word/line selection), other buttons, presses with no caret point
// (e.g. on a scrollbar), and drags starting outside a box all keep the browser's
// native behaviour, as does every drag elsewhere in the page.

export const CODE_BOX_SELECTOR = ".md pre, .tool-pre";

// Is this pointer press one we should drive by hand?
export function isConfinedDragStart(e) {
	if (!e || e.pointerType !== "mouse") return false;
	if (e.button !== 0) return false;
	if (e.isPrimary === false) return false;
	if ((e.detail ?? 1) > 1) return false; // double/triple-click: keep native word/line select
	return typeof e.clientX === "number" && typeof e.clientY === "number";
}

// The caret point (a {node, offset} pair) under a viewport position, across
// browsers: Chrome/Safari expose caretRangeFromPoint (a collapsed Range),
// Firefox caretPositionFromPoint ({offsetNode, offset}). Null when neither API
// answers — callers then leave the press native (e.g. scrollbar drags).
export function caretPoint(doc, x, y) {
	if (typeof doc?.caretRangeFromPoint === "function") {
		const range = doc.caretRangeFromPoint(x, y);
		if (range) return { node: range.startContainer, offset: range.startOffset };
	}
	if (typeof doc?.caretPositionFromPoint === "function") {
		const pos = doc.caretPositionFromPoint(x, y);
		if (pos) return { node: pos.offsetNode, offset: pos.offset };
	}
	return null;
}

// Order two {node, offset} points in document order (-1/0/1 for a </==/> b),
// using a collapsed range at `a` and Range.comparePoint for `b`.
export function comparePoints(doc, a, b) {
	if (a.node === b.node) return Math.sign(a.offset - b.offset);
	const range = doc.createRange();
	range.setStart(a.node, a.offset);
	range.setEnd(a.node, a.offset);
	const at = range.comparePoint(b.node, b.offset); // -1: b before a, 0: at a, 1: b after a
	return at === 0 ? 0 : -at;
}

export function pointInside(doc, point, bounds) {
	return comparePoints(doc, point, bounds.start) >= 0 && comparePoints(doc, point, bounds.end) <= 0;
}

// The box's own boundary points: before its first child and after its last.
export function boxBounds(box) {
	return {
		start: { node: box, offset: 0 },
		end: { node: box, offset: box.childNodes?.length ?? 0 },
	};
}

// Pull a drag point back into the box: a point before the box clamps to its
// start, a point after it to its end, a point inside is kept as-is.
export function clampPoint(doc, point, bounds) {
	if (comparePoints(doc, point, bounds.start) < 0) return bounds.start;
	if (comparePoints(doc, point, bounds.end) > 0) return bounds.end;
	return point;
}

// A Range spanning two points in document order (dragging backwards is fine).
export function rangeFromPoints(doc, a, b) {
	const [first, second] = comparePoints(doc, a, b) <= 0 ? [a, b] : [b, a];
	const range = doc.createRange();
	range.setStart(first.node, first.offset);
	range.setEnd(second.node, second.offset);
	return range;
}

// Replace the current selection with the range between two points.
export function selectBetween(doc, a, b) {
	const sel = doc.getSelection?.();
	if (!sel) return false;
	sel.removeAllRanges();
	sel.addRange(rangeFromPoints(doc, a, b));
	return true;
}

// One delegated handler on `root` (the transcript). Returns a detach function.
// While a confined drag runs, pointermove/up are listened for on the document
// so the drag keeps working when the pointer leaves the box or the transcript.
export function attachCodeSelection(root, doc = document) {
	let drag = null;

	function endDrag() {
		if (!drag) return;
		drag = null;
		doc.removeEventListener("pointermove", onMove, true);
		doc.removeEventListener("pointerup", onUp, true);
		doc.removeEventListener("pointercancel", onUp, true);
		doc.defaultView?.removeEventListener?.("blur", onUp);
	}

	function onUp() {
		endDrag();
	}

	function onMove(e) {
		if (!drag || e.pointerType !== "mouse") return;
		if (drag.box.isConnected === false) return void endDrag(); // transcript re-rendered mid-drag (streaming)
		let point = caretPoint(doc, e.clientX, e.clientY);
		if ((!point || !pointInside(doc, point, drag.bounds)) && typeof drag.box.getBoundingClientRect === "function") {
			// The pointer overshot the box: ask again clamped into the box's rect, so
			// overshooting right/bottom selects to the visible line/box edge rather
			// than always to the very end. Fall back to the boundary clamp below.
			const r = drag.box.getBoundingClientRect();
			if (r && r.width > 0 && r.height > 0) {
				const cx = Math.min(Math.max(e.clientX, r.left + 1), r.right - 1);
				const cy = Math.min(Math.max(e.clientY, r.top + 1), r.bottom - 1);
				point = caretPoint(doc, cx, cy) ?? point;
			}
		}
		if (!point) return;
		selectBetween(doc, drag.anchor, clampPoint(doc, point, drag.bounds));
	}

	function onDown(e) {
		if (drag || !isConfinedDragStart(e)) return;
		const box = e.target?.closest?.(CODE_BOX_SELECTOR);
		if (!box) return;
		const anchor = caretPoint(doc, e.clientX, e.clientY);
		if (!anchor) return; // no caret here (scrollbar etc.): keep native behaviour
		const bounds = boxBounds(box);
		drag = { box, bounds, anchor: clampPoint(doc, anchor, bounds) };
		e.preventDefault(); // we drive the selection by hand from here
		doc.addEventListener("pointermove", onMove, true);
		doc.addEventListener("pointerup", onUp, true);
		doc.addEventListener("pointercancel", onUp, true);
		doc.defaultView?.addEventListener?.("blur", onUp);
		selectBetween(doc, drag.anchor, drag.anchor); // collapse at the anchor, clearing any old selection
	}

	root.addEventListener("pointerdown", onDown);
	return () => {
		endDrag();
		root.removeEventListener("pointerdown", onDown);
	};
}
