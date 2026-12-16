// Shared stroke icons (PR3-2): pure 24x24 path/circle definitions, so tests can load
// this file without a browser. The caller (app.js) owns creating SVG elements from
// these entries; nothing here touches the DOM.

export const ICONS = Object.freeze({
	gear: Object.freeze({
		paths: Object.freeze([
			"M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
		]),
		circles: Object.freeze([Object.freeze({ cx: 12, cy: 12, r: 3 })]),
		filled: false,
	}),
	plus: Object.freeze({
		paths: Object.freeze(["M12 5v14M5 12h14"]),
		circles: Object.freeze([]),
		filled: false,
	}),
	pin: Object.freeze({
		paths: Object.freeze(["M8 3h8l-1.5 6 2.5 3H7l2.5-3z", "M12 12v9"]),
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
