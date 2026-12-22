// Jump rail (WA-7): pure tick computation for the thin right-edge rail. Blocks are the
// loaded window's jumpable blocks in order ({ target, kind } with kind "turn" | "fold" |
// error"); targets are opaque (entry keys in tests, elements in app.js). Synthetic ticks:
// "earlier" first when more history exists, "needsyou" last when a needs-you card is open.
export function jumpTicks(blocks, opts = {}) {
	const list = Array.isArray(blocks) ? blocks.filter((b) => b && b.kind) : [];
	const out = [];
	if (opts.hasEarlier) out.push({ target: "earlier", kind: "earlier" });
	for (const b of list) out.push({ target: b.target, kind: b.kind });
	if (opts.needsYou) out.push({ target: "dock", kind: "needsyou" });
	const n = out.length;
	return out.map((t, i) => ({ target: t.target, kind: t.kind, pos: n <= 1 ? 0 : i / (n - 1) }));
}

export function tickClass(kind) {
	return `jump-tick tick-${kind}`;
}
