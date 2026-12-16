// Regression guards (UI PR8-4): sweep-style static pins on the shell markup and the
// top-level public/*.js modules. Like the neighbouring static tests, these read
// public/index.html / public/app.js as text (no DOM execution), so they pin the
// markup/wiring that exists rather than assistive-tech behaviour at runtime.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const publicDir = join(root, "public");
const html = readFileSync(join(publicDir, "index.html"), "utf8");
const js = readFileSync(join(publicDir, "app.js"), "utf8");
const stateJs = readFileSync(join(publicDir, "state.js"), "utf8");

// Attribute value for `name` in an opening-tag string, or null. The (?:^|\s)
// anchor keeps e.g. `data-id=` from answering a lookup for `id=`.
const attr = (attrs: string, name: string) => attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? null;
const hasHiddenAttr = (attrs: string) => /(?:^|\s)hidden(?=[\s=/>]|$)/.test(attrs);
const tagById = (id: string) => html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`))?.[0] ?? "";

const VOID_ELEMENTS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

test("every in-scope form control in index.html has an accessible name", () => {
	// Scope: an input/textarea/select is in scope when its OWN tag carries no
	// `hidden` attribute and its type is not "hidden". Controls inside
	// initially-hidden subtrees (settings panels, the chat panel) stay IN scope:
	// those subtrees are shown on demand, so the control still needs a name when
	// it appears. A tiny open-tag stack is kept only to detect a wrapping
	// <label> ancestor; it is not a DOM parser (closing tags pop to the matching
	// open tag, void/self-closing tags never push). No total control count is
	// pinned. Exempt exactly: #attachfile and #attachdirpick (type=file +
	// hidden, reached only through the attach menu buttons).
	const exempt = new Set(["attachfile", "attachdirpick"]);
	const labelFors = new Set<string>();
	for (const m of html.matchAll(/<label\b[^>]*>/g)) {
		const target = attr(m[0], "for");
		if (target) labelFors.add(target);
	}
	const stack: string[] = [];
	const unnamed: string[] = [];
	for (const m of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g)) {
		const closing = m[1] === "/";
		const tag = m[2].toLowerCase();
		const attrs = m[3];
		if (closing) {
			for (let i = stack.length - 1; i >= 0; i--) {
				if (stack[i] === tag) {
					stack.length = i;
					break;
				}
			}
			continue;
		}
		if (tag === "input" || tag === "textarea" || tag === "select") {
			const id = attr(attrs, "id") ?? "";
			const type = (attr(attrs, "type") ?? "").toLowerCase();
			const isExempt = exempt.has(id) && type === "file" && hasHiddenAttr(attrs);
			if (type !== "hidden" && !hasHiddenAttr(attrs) && !isExempt) {
				const hasName =
					(attr(attrs, "aria-label") ?? "").trim() !== "" ||
					(attr(attrs, "aria-labelledby") ?? "").trim() !== "" ||
					(id !== "" && labelFors.has(id)) ||
					stack.includes("label");
				if (!hasName) unnamed.push(id !== "" ? `${tag}#${id}` : m[0].replace(/\s+/g, " ").trim());
			}
		}
		if (!VOID_ELEMENTS.has(tag) && !attrs.trimEnd().endsWith("/")) stack.push(tag);
	}
	assert.deepEqual(unnamed, [], `every in-scope form control has an accessible name; unnamed: ${unnamed.join(", ")}`);
});

test("every static button has text or an aria-label, except the two JS-filled buttons", () => {
	// Exempt exactly: #modelchip and #workingtext, whose contents are filled by
	// app.js at runtime (pinned below). A button with only an SVG/graphic and no
	// text and no aria-label is unnamed and fails here.
	const unnamedButtons: string[] = [];
	for (const m of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
		const text = m[2]
			.replace(/<[^>]*>/g, " ")
			.replace(/&nbsp;/gi, " ")
			.replace(/\s+/g, " ")
			.trim();
		const ariaLabel = (attr(m[1], "aria-label") ?? "").trim();
		if (text === "" && ariaLabel === "") unnamedButtons.push(attr(m[1], "id") ?? "(no id)");
	}
	assert.deepEqual(
		[...unnamedButtons].sort(),
		["modelchip", "workingtext"],
		`the only unnamed static buttons are the JS-filled exemptions; unnamed button ids: ${unnamedButtons.join(", ")}`,
	);
	// The two exemptions really are filled by JS, which is why they may be empty
	// in the static shell: #modelchip via its module-level element variable, and
	// #workingtext via a direct getElementById textContent write.
		// PR7-3 flip (same-strength): declaration moved app.js -> state.js; assert reads state.js text.
	assert.ok(stateJs.includes('const modelChipEl = document.getElementById("modelchip");'), "#modelchip is grabbed by state.js");
	assert.ok(js.includes('modelChipEl.textContent = text ?? "";'), "#modelchip is filled by app.js (modelChipEl.textContent)");
	assert.ok(js.includes('if (text) document.getElementById("workingtext").textContent = text;'), "#workingtext is filled by app.js (getElementById textContent write)");
});

test("final toast markup: aria-hidden pill plus polite/status and alert sr-only twins wired in app.js", () => {
	const pill = tagById("toast");
	assert.ok(pill.includes('aria-hidden="true"'), "#toast pill is aria-hidden");
	assert.ok(!pill.includes('role="status"'), "#toast pill carries no role=status");
	assert.ok(!pill.includes("aria-live"), "#toast pill carries no aria-live");
	assert.ok(tagById("toastpolite").includes('role="status"'), "#toastpolite is the role=status announcer");
	assert.ok(tagById("toastalert").includes('role="alert"'), "#toastalert is the role=alert announcer");
	assert.ok(
		js.includes('createToastView(document.getElementById("toast"), undefined, { politeEl: document.getElementById("toastpolite"), alertEl: document.getElementById("toastalert") })'),
		"app.js passes both #toastpolite and #toastalert to createToastView",
	);
});

test("index.html has no inline event handlers and no public/*.js calls a bare .show()", () => {
	// Inline-handler scan is restricted to inside tags, so prose text in the page
	// cannot false-positive. The .show() scan covers public/*.js recursively
	// (PR7-2 views/ included; vendor/ bundles are third-party and out of scope), mirroring the
	// confirm/prompt sweep in tests/messages-ui.test.ts. The empty-argument
	// pattern /\b\w+\.show\(\)/ deliberately does not match legitimate calls such
	// as toastView.show(text, tone) or dialog.showModal().
	const inlineHandlers: string[] = [];
	for (const m of html.matchAll(/<[^>]*>/g)) {
		if (/\son[a-z]+\s*=/i.test(m[0])) inlineHandlers.push(m[0].replace(/\s+/g, " ").trim());
	}
	assert.deepEqual(inlineHandlers, [], `no inline on*= handlers inside index.html tags; found: ${inlineHandlers.join(", ")}`);

	const showCalls: string[] = [];
	const jsNames: string[] = [];
	const collectJs = (d: string, prefix = ""): void => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			if (prefix === "" && e.name === "vendor") continue;
			const rel = prefix ? `${prefix}/${e.name}` : e.name;
			if (e.isDirectory()) collectJs(join(d, e.name), rel);
			else if (e.isFile() && e.name.endsWith(".js")) jsNames.push(rel);
		}
	};
	collectJs(publicDir);
	for (const name of jsNames.sort()) {
		const lines = readFileSync(join(publicDir, name), "utf8").split("\n");
		lines.forEach((line, i) => {
			if (/\b\w+\.show\(\)/.test(line)) showCalls.push(`${name}:${i + 1}: ${line.trim()}`);
		});
	}
	assert.deepEqual(showCalls, [], `no bare .show() calls in public/*.js; found: ${showCalls.join(", ")}`);
});
