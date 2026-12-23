// LIVE-STREAM client view model (LS-3): pure helpers for the ONE live block rendered after the
// last entry while a generation is writing. DOM building stays in app.js render() (the views
// modules are pure-data precedents); this module owns the block list and the cache signature.

export function liveBlocksOf(live) {
	if (!live || !Array.isArray(live.blocks)) return [];
	const out = [];
	for (const b of live.blocks) {
		if (!b || typeof b !== "object") continue;
		const text = typeof b.text === "string" ? b.text : "";
		if (b.kind === "thinking") {
			if (!text.trim() && b.redacted !== true) continue;
			out.push({ kind: "thinking", text, redacted: b.redacted === true, lines: text ? text.split("\n").length : 0 });
		} else if (b.kind === "text") {
			if (!text) continue;
			out.push({ kind: "note", heading: "Writing…", text });
		}
	}
	return out;
}

// Cache signature for the live block: key + per-block kind/lengths. Appended-only deltas grow
// lengths, so any growth (or a reset's key change) rebuilds the block in place; identical
// lengths under the same key mean identical content under the LS-2 protocol.
export function liveSignature(live) {
	if (!live || !Array.isArray(live.blocks)) return "";
	return `${live.key}|${live.blocks.map((b) => `${b.kind === "thinking" ? "t" : "x"}${b.redacted ? "r" : ""}:${String(b.text ?? "").length}`).join(",")}`;
}
