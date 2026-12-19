// The folder-row gear and pin buttons were removed 2026-12-18 at the user's request:
// their actions live in the always-visible Folder actions menu, so no .folder-pin CSS
// remains (server folder.pin unchanged). On 2026-12-19 the New chat plus moved back to
// the folder row (out of that menu) and is always visible like the Folder actions
// button \u2014 the pre-2026-12-18 hover-hide for row icons is not restored.
// This file previously pinned the hover-hide behaviour; rewritten for the new invariant.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const css = readFileSync(join(import.meta.dirname, "..", "public", "app.css"), "utf8");
const noComments = css.replace(/\/\*[\s\S]*?\*\//g, "");

test("no folder-plus button is hidden at opacity 0 (both the New chat plus and the Folder actions button are always visible)", () => {
	const rules = [...noComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
	const hiddenFolderPlus = rules.filter(
		([, selector, body]) => selector.includes("folder-plus") && /opacity:\s*0\b/.test(body),
	);
	assert.equal(hiddenFolderPlus.length, 0, "no opacity: 0 folder-plus rule remains");
	assert.doesNotMatch(css, /:not\(\.folder-more\)/, "the old :not(.folder-more) hover-hide rules are gone");
	assert.match(css, /#chats button\.folder-plus \{/, "the shared .folder-plus button sizing remains for both row buttons (New chat plus and Folder actions)");
	assert.match(css, /#chats button\.folder-plus:hover:not\(:disabled\) \{/, "the .folder-plus hover style remains");
});

test("the .folder-pin row-button CSS is gone (pin/unpin is a Folder actions menu item)", () => {
	assert.doesNotMatch(css, /folder-pin/);
});
