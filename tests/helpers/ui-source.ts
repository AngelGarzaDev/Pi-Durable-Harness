// Shared public-source readers for string-pin UI tests (FO T5, 2026-12-18).
// Extracted from tests/phone-ui.test.ts mediaBlockInner/rulesOf so the five
// migrated files stop reinventing readFileSync + 760px slicing. Semantics are
// deliberately identical to the phone-ui originals: brace-counted media block
// extraction (later rules cannot leak into a slice) and comment-stripped rule
// lists. First-vs-last 760px block access stays explicit — callers differ.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const publicDir = join(import.meta.dirname, "..", "..", "public");

export function readPublic(name: string): string {
	return readFileSync(join(publicDir, name), "utf8");
}

// Inner text of the @media block whose opening is at `start` (brace-counted,
// so later rules in the file cannot leak into the slice).
export function mediaBlockInner(css: string, start: number): string {
	const open = css.indexOf("{", start);
	assert.ok(open > start, "760px block opens");
	let depth = 0;
	for (let i = open; i < css.length; i++) {
		if (css[i] === "{") depth++;
		else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
	}
	throw new Error("760px block closes");
}

// Rules of a block inner text as {selector, body} pairs, comments stripped.
export function rulesOf(inner: string): { selector: string; body: string }[] {
	const text = inner.replace(/\/\*[\s\S]*?\*\//g, "");
	const rules: { selector: string; body: string }[] = [];
	for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		rules.push({ selector: m[1].trim(), body: m[2] });
	}
	return rules;
}

export function first760Inner(css: string): string {
	const start = css.indexOf("@media (max-width: 760px)");
	assert.ok(start >= 0, "the first 760px block exists");
	return mediaBlockInner(css, start);
}

export function last760Inner(css: string): string {
	const start = css.lastIndexOf("@media (max-width: 760px)");
	assert.ok(start >= 0, "the last 760px block exists");
	return mediaBlockInner(css, start);
}
