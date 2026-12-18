// Markdown sanitizer policy (public/views/markdown-view.js): assistant output must not be able
// to make the browser fetch arbitrary URLs or render interactive/spoofed markup. The module
// needs a browser DOM (DOMPurify.addHook at import, marked vendor bundle), so — like the other
// DOM-bound public/ pins — the policy is pinned at the source and the forbid lists are checked
// as data extracted from the file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = readFileSync(join(root, "public/views/markdown-view.js"), "utf8");

function listOf(name: string): string[] {
	const m = src.match(new RegExp(`const ${name} = \\[([^\\]]+)\\]`));
	assert.ok(m, `${name} is defined as a list literal`);
	return [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

test("sanitizer forbids fetch-capable tags beyond img", () => {
	const tags = listOf("FORBID_TAGS");
	for (const t of ["img", "image", "video", "audio", "source", "track", "form", "input", "button", "select", "textarea", "iframe", "object", "embed", "style", "feImage"]) {
		assert.ok(tags.includes(t), `FORBID_TAGS includes ${t}`);
	}
});

test("sanitizer forbids fetch-triggering attributes", () => {
	const attrs = listOf("FORBID_ATTR");
	for (const a of ["poster", "background", "autoplay", "style"]) {
		assert.ok(attrs.includes(a), `FORBID_ATTR includes ${a}`);
	}
});

test("renderMarkdown passes both forbid lists to the sanitizer", () => {
	assert.match(src, /sanitizeHtml\(marked\.parse\(String\(text \?\? ""\), \{ async: false \}\), \{ FORBID_TAGS, FORBID_ATTR \}\)/);
	assert.doesNotMatch(src, /FORBID_TAGS: \["img"\]/, "the img-only ban is gone");
});

test("link hook leaves empty and fragment anchors in-page", () => {
	assert.match(src, /const href = \(node\.getAttribute\("href"\) \?\? ""\)\.trim\(\);/, "href is trimmed so a leading-space fragment stays in-page");
	assert.match(src, /if \(!href \|\| href\.startsWith\("#"\)\) return;/);
	assert.match(src, /node\.setAttribute\("target", "_blank"\);/, "external links still open in a new tab");
});
