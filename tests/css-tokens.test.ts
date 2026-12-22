// Card 4A (Reports PR4) + PR2-1 CSS token guard: colour/radius/font-size literals live in
// the :root token block. Outside :root a hex/rgba literal is allowed only on a line carrying
// the allow-list marker comment (/* literal: ... */) — used for the documented exceptions
// (scrim/backdrop/shadow colours, the body font size and the code-chip radius), which stay
// literal on purpose. Accent tints are tokens (--accent-tint* in :root), not literals.
// No DOM execution.
import { test } from "node:test";
import assert from "node:assert/strict";
import { first760Inner, last760Inner, readPublic } from "./helpers/ui-source.ts";

const css = readPublic("app.css");
const rootStart = css.indexOf(":root");
assert.ok(rootStart >= 0, ":root token block exists");
const rootEnd = css.indexOf("}", rootStart);
const rootBlock = css.slice(rootStart, rootEnd + 1);
const outsideLines = (css.slice(0, rootStart) + css.slice(rootEnd + 1)).split("\n");

test("no hex/rgba literals outside :root except allow-listed scrim lines; accent tints live in :root", () => {
	const literal = /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])|\brgba?\(/;
	const offenders = outsideLines.filter((line) => literal.test(line) && !line.includes("/* literal:"));
	assert.deepEqual(offenders, [], "every literal colour outside :root carries a /* literal: ... */ allow-list marker");
	// PR2-1 flip: the accent alphas are :root tokens now, not allow-listed literals.
	assert.match(rootBlock, /--accent-tint: rgba\(122,162,247,\.14\);/, "--accent-tint token is the .14 accent alpha");
	assert.match(rootBlock, /--accent-tint-soft: rgba\(122,162,247,\.05\);/, "--accent-tint-soft token is the .05 accent alpha");
	assert.match(rootBlock, /--accent-tint-ring: rgba\(122,162,247,\.12\);/, "--accent-tint-ring token is the .12 accent alpha");
	assert.deepEqual(
		outsideLines.filter((line) => /rgba\(\s*122\s*,\s*162\s*,\s*247/.test(line)),
		[],
		"no accent rgba(122,162,247 ...) literal outside :root",
	);
	// The documented scrim exceptions really are still there, marked.
	assert.ok(outsideLines.some((l) => l.includes("dialog::backdrop") && l.includes("/* literal: scrim */")), "backdrop scrim stays literal and allow-listed");
});

test("radius literals outside :root use the radius tokens, defined once in :root", () => {
	assert.deepEqual(
		outsideLines.filter((line) => /border-radius:\s*(8px|12px|10px)\b/.test(line)),
		[],
		"no border-radius: 8px/10px/12px literals outside :root",
	);
	assert.match(rootBlock, /--radius-sm: 8px;/, "--radius-sm token is 8px");
	assert.match(rootBlock, /--radius-lg: 12px;/, "--radius-lg token is 12px");
	assert.match(rootBlock, /--radius: 10px;/, "--radius token is 10px");
});

test("no numeric font-size/radius/font-shorthand literals outside :root except allow-listed lines", () => {
	// PR2-1: line-based offenders over outsideLines (the :root token definitions are already
	// excluded by the slice above, so --fs-*/--r-* definitions never trip these). Each check
	// is exempt only when the line carries a /* literal: ... */ marker (body size, code chip).
	const checks: [RegExp, string][] = [
		[/border-radius:\s*[^;]*\.?\d+(px|rem|%)/, "border-radius"],
		[/font-size:\s*\.?\d+(rem|px)\b/, "font-size"],
		[/(?<![\w-])font:\s*\.?\d+(rem|px)\b/, "font shorthand"],
	];
	for (const [pattern, label] of checks) {
		const offenders = outsideLines.filter((line) => pattern.test(line) && !line.includes("/* literal:"));
		assert.deepEqual(offenders, [], `no unmarked numeric ${label} literal outside :root`);
	}
});

test("exactly two em font-sizes remain (.md code and .question-hint)", () => {
	assert.equal([...css.matchAll(/font-size:\s*\.?\d+em\b/g)].length, 2, "only the two em-relative font-sizes stay literal");
	assert.match(css, /\.md code \{[^}]*font-size: \.86em;/, ".md code keeps its .86em size");
	assert.match(css, /\.question-hint[^}]*font-size: \.85em;/, ".question-hint keeps its .85em size");
});

test("breakpoints: two 760px blocks, no 40rem, #globaldlg in first block, .ws-grid in last block after its base rule", () => {
	assert.equal([...css.matchAll(/@media \(max-width: 760px\)/g)].length, 2, "exactly two 760px blocks (first stays first for the phone-ui slice)");
	assert.equal([...css.matchAll(/40rem/g)].length, 0, "the 40rem one-liners are gone");
	const firstInner = first760Inner(css);
	assert.match(firstInner, /#globaldlg \{ padding: \.85rem \.9rem; \}/, "first 760px block carries the #globaldlg padding rule moved from 40rem");
	const lastInner = last760Inner(css);
	assert.match(lastInner, /\.ws-grid \{ grid-template-columns: 1fr; \}/, "last 760px block carries the .ws-grid rule moved from 40rem");
	assert.ok(css.indexOf(".ws-grid { display: grid;") < css.lastIndexOf("@media (max-width: 760px)"), "base .ws-grid rule precedes the last 760px block so the media rule wins the cascade");
});

test("cascade order: media/override rules follow their equal-specificity bases (2026-12-18 FO T1)", () => {
	// Presence pins cannot catch a rule placed before its base: at equal specificity the later rule wins.
	// Each pair is [overrideAnchor, baseAnchor] with distinct unique substrings; the override must come later.
	// (.ws-grid vs last 760px block is pinned above; not duplicated here.)
	const pairs: [string, string][] = [
		// Working spinners have no reduced-motion override since SPIN1 (2026-12-19, owner bug): their spin is pinned in working-view.test.ts; the stops below still follow their bases.
		[".chat-attention-dot, .folder-attention-dot { animation: none; }", ".chat-attention-dot { flex:"],
		[".folder-attention-dot { animation: none; }", ".folder-attention-dot { flex:"],
		["@media (prefers-reduced-motion: reduce) { .focus-dot { animation: none; } }", ".focus-dot { flex:"],
		["@media (hover: none) { .entry-actions { opacity: .7; }", ".entry-actions { display: flex;"],
		["@media (hover: none) { .codewrap .copy { opacity: .7; } }", ".codewrap .copy { position: absolute"],
		["#chatpanel select, #instrtext, #schedtext, dialog textarea { font-size: var(--fs-base); }", "#chatpanel select { max-width"],
	];
	for (const [override, base] of pairs) {
		assert.ok(css.includes(override), `override anchor exists: ${override}`);
		assert.ok(css.includes(base), `base anchor exists: ${base}`);
		assert.ok(css.indexOf(override) > css.indexOf(base), `override must follow base in cascade: ${override} after ${base}`);
	}
});

test("no token is defined as a reference to itself", () => {
	assert.doesNotMatch(css, /(--[\w-]+):\s*var\(\1\)/, "a self-referential token would compute to nothing");
});

test("--mono is defined in :root and every var(--x) without a fallback resolves (WA-FIX gap 1)", () => {
	assert.match(rootBlock, /--mono:\s*'JetBrains Mono', ui-monospace, "SF Mono", Menlo, Consolas, monospace;/, "--mono token is the JetBrains Mono stack");
	assert.doesNotMatch(css, /var\(--font-mono/, "no var(--font-mono) uses remain; the fold band uses var(--mono)");
	const uncommented = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const defs = new Set([...uncommented.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
	const unresolved: string[] = [];
	for (const m of uncommented.matchAll(/var\(\s*(--[\w-]+)\s*(,|\))/g)) {
		if (m[2] === ")" && !defs.has(m[1])) unresolved.push(m[1]);
	}
	assert.deepEqual(unresolved, [], "every var(--x) without a fallback is defined in app.css");
});
