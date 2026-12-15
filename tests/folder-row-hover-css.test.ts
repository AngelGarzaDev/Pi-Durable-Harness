// The folder-row pin/gear/+ buttons are hidden until the row is hovered or
// focused (opacity only, so they stay tabbable and nothing shifts); the ⋯
// menu button stays always visible. Touch surfaces (hover:none and the last
// 760px block) keep them visible, like the chat-delete button.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dirname, "..", "public", "app.css"), "utf8");

// Inner text of the @media block whose opening is at `start` (brace-counted,
// so later rules in the file cannot leak into the slice), as in phone-ui.test.ts.
function mediaBlockInner(start: number): string {
	const open = css.indexOf("{", start);
	assert.ok(open > start, "760px block opens");
	let depth = 0;
	for (let i = open; i < css.length; i++) {
		if (css[i] === "{") depth++;
		else if (css[i] === "}" && --depth === 0) return css.slice(open + 1, i);
	}
	assert.fail("760px block closes");
}

test("pin/gear/+ start invisible and appear on row hover or focus", () => {
	assert.match(
		css,
		/#chats button\.folder-plus:not\(\.folder-more\) \{[^}]*opacity:\s*0\b/,
		"folder-row buttons must start at opacity 0",
	);
	assert.match(
		css,
		/#chats \.folder-row:hover button\.folder-plus:not\(\.folder-more\)[^{]*\{\s*opacity:\s*1\b/,
		"hovering the folder row reveals the buttons",
	);
	assert.match(
		css,
		/#chats \.folder-row:focus-within button\.folder-plus:not\(\.folder-more\)[^{]*\{\s*opacity:\s*1\b/,
		"focusing within the folder row reveals the buttons",
	);
});

test("no opacity: 0 rule targets the ⋯ (.folder-more) button", () => {
	const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const rules = [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
	const hiddenFolderPlus = rules.filter(
		([, selector, body]) => selector.includes("folder-plus") && /opacity:\s*0\b/.test(body),
	);
	assert.ok(hiddenFolderPlus.length >= 1, "an opacity: 0 folder-plus rule exists");
	for (const [, selector] of hiddenFolderPlus) {
		assert.ok(
			selector.includes(":not(.folder-more)"),
			`every opacity: 0 folder-plus rule excludes .folder-more: ${selector.trim()}`,
		);
		const targets = selector.replace(/:not\(\.folder-more\)/g, "");
		assert.ok(!targets.includes(".folder-more"), `.folder-more is never the hidden target: ${selector.trim()}`);
	}
});

test("on hover:none surfaces the buttons stay visible", () => {
	assert.match(
		css,
		/@media \(hover:\s*none\) \{[^{}]*#chats button\.folder-plus:not\(\.folder-more\) \{[^}]*opacity:\s*1\b/,
		"hover:none sets the folder-row buttons to opacity 1",
	);
	const hideAt = css.search(/#chats button\.folder-plus:not\(\.folder-more\) \{[^}]*opacity:\s*0\b/);
	const hoverNoneAt = css.indexOf("@media (hover: none) { #chats button.folder-plus:not(.folder-more)", hideAt);
	assert.ok(hideAt >= 0 && hoverNoneAt > hideAt, "the hover:none block comes after the hide rule");
});

test("in the last 760px block the buttons are visible at opacity 1", () => {
	const lastInner = mediaBlockInner(css.lastIndexOf("@media (max-width: 760px)"));
	assert.match(
		lastInner,
		/#chats button\.folder-plus:not\(\.folder-more\) \{[^}]*opacity:\s*1\b/,
		"phone block reveals the folder-row buttons (opacity only)",
	);
});

test("no new 44px sizing: min-height: 44px still occurs exactly twice file-wide", () => {
	assert.equal([...css.matchAll(/min-height:\s*44px/g)].length, 2, "min-height: 44px count is unchanged");
});
