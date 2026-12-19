// Shared stroke icons (PR3-2): pure 24x24 path/circle definitions, so tests can load
// this file without a browser. The caller (app.js) owns creating SVG elements from
// these entries; nothing here touches the DOM.
// The gear/pin entries were removed 2026-12-18 with their folder-row buttons
// (settings/pin-unpin live in the Folder actions menu as text items). The plus
// entry was removed then too and restored 2026-12-19: New chat moved back to a
// plus icon in the folder row, out of the Folder actions menu.

export const ICONS = Object.freeze({
	plus: Object.freeze({
		paths: Object.freeze(["M12 5v14M5 12h14"]),
		circles: Object.freeze([]),
		filled: false,
	}),
	more: Object.freeze({
		paths: Object.freeze([]),
		circles: Object.freeze([
			Object.freeze({ cx: 12, cy: 5, r: 1.75 }),
			Object.freeze({ cx: 12, cy: 12, r: 1.75 }),
			Object.freeze({ cx: 12, cy: 19, r: 1.75 }),
		]),
		filled: true,
	}),
	close: Object.freeze({
		paths: Object.freeze(["M6 6l12 12M18 6L6 18"]),
		circles: Object.freeze([]),
		filled: false,
	}),
});
