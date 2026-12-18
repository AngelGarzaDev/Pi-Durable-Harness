// Shared stroke icons (PR3-2): pure 24x24 path/circle definitions, so tests can load
// this file without a browser. The caller (app.js) owns creating SVG elements from
// these entries; nothing here touches the DOM.
// The gear/plus/pin entries were removed 2026-12-18: their folder-row buttons are
// gone (settings/new-chat/pin-unpin now live in the Folder actions menu as text items).

export const ICONS = Object.freeze({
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
