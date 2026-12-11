// Settings Folders panel (GUI overhaul Phase 6 Card 6C): the old standalone #wsdlg dialog is gone;
// folder settings live in the Folders panel inside Settings, opened via the guarded openSettings() seam.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const css = readFileSync(join(root, "public/app.css"), "utf8");
const js = readFileSync(join(root, "public/app.js"), "utf8");

test("the standalone workspace dialog is gone from public/", () => {
	for (const [name, src] of [["index.html", html], ["app.js", js], ["app.css", css]] as const) {
		assert.doesNotMatch(src, /wsdlg/, `${name} must not reference wsdlg`);
	}
	assert.match(html, /<section data-panel="folders" class="settings-panel ws-panel" hidden>/, "the Folders panel replaces the dialog");
});

test("openWorkspace opens Settings at the Folders panel through the guarded openSettings seam", () => {
	assert.match(js, /function openSettings\(\) \{\s*if \(!globalDlg\.open\) \{\s*globalDlg\.showModal\(\);\s*ws\.send\(JSON\.stringify\(\{ type: "api-keys-get" \}\)\);/);
	assert.match(js, /document\.getElementById\("globalbtn"\)\.onclick = \(\) => openSettings\(\);/, "the sidebar Settings buttons uses the same guarded seam");
	assert.match(js, /function openWorkspace\(folder\) \{\s*openSettings\(\);\s*showSettingsSection\("folders"\);/);
	assert.match(js, /function loadWorkspace\(folder\) \{[\s\S]*?wsFolderBody\.hidden = false;/, "loading a folder shows the panel body");
	assert.match(js, /ws\.send\(JSON\.stringify\(\{ type: "workspace-get", folder \}\)\);/);
	assert.match(js, /ws\.send\(JSON\.stringify\(\{ type: "workspace-agents-get", folder \}\)\);/);
	assert.match(js, /wsFolderSelect\.onchange = \(\) => \{/, "the picker loads the chosen folder without reopening anything");
});

test("folder-deleted and folder-renamed stay inside the panel instead of closing a dialog", () => {
	assert.match(js, /msg\.type === "folder-deleted"\) \{\s*if \(msg\.folder === wsFolder\) \{ wsFolder = null; syncFolderSelect\(\); \}/, "deleting the open folder clears to the empty state in-panel");
	assert.match(js, /if \(msg\.folder === wsFolder\) \{ wsFolder = msg\.newFolder; syncFolderSelect\(\); loadWorkspace\(msg\.newFolder\); \}/, "renaming the open folder refetches it under the new name");
	assert.match(js, /if \(globalDlg\.open && wsFolder\) \{/, "folder messages are shown only while Settings is open on a folder");
	assert.match(js, /document\.getElementById\("wsclose"\)\.onclick = \(\) => globalDlg\.close\(\);/, "Close closes Settings");
});

test("the picker state is initialized above renderChats (no TDZ on the init-time render)", () => {
	const hoist = js.indexOf("let wsFolder = null;");
	assert.ok(hoist > 0, "wsFolder is declared once");
	assert.ok(hoist < js.indexOf("function renderChats"), "wsFolder is initialized before renderChats' first synchronous call");
	assert.ok(js.indexOf("function syncFolderSelect()") < js.indexOf("function renderChats"), "syncFolderSelect is defined above renderChats");
	assert.match(js, /settingsFolderOptions\(lastGroups\)/, "the picker options derive from the last chats groups");
	assert.match(js, /\} else if \(wsFolder\) \{[\s\S]*?option\.value = wsFolder;/, "a renamed folder not yet in the rebuilt options shows as a temporary selected option");
	assert.match(js, /wsFolder = null;\s*wsFolderSelect\.value = "";\s*wsFolderBody\.hidden = true;/, "the empty state clears the select too (reviewer finding: invalid-folder open must not leave a stale selection)");
	assert.match(js, /lastGroups = groups;/, "renderChats remembers its groups for the picker");
});

test('"Use global" wording: selects and inherited-value placeholders (D8)', () => {
	assert.match(js, /fillModelSelect\(wsModel, current\?\.models \?\? \[\], "Use global"\)/);
	assert.match(js, /fillThinkingSelect\(wsThinking, undefined, "Use global"\)/);
	assert.ok(js.includes("Use global (${current.settings.contextLimit})"), "context limit placeholder names the inherited value");
	assert.ok(js.includes("Use global (${current.settings.maxTurns})"), "max turns placeholder names the inherited value");
	assert.doesNotMatch(js, /Global default/, "the old Global default wording is gone");
	assert.equal([...html.matchAll(/placeholder="Use global"/g)].length, 2, "both number inputs carry the static Use global placeholder");
});

test("the Folders panel is gated: the unlock bar shows there (pushes change + folder delete need the token)", () => {
	assert.match(js, /gatedSettingsSections = new Set\(\["voice", "ai", "git", "machines", "mcp", "secrets", "folders"\]\)/);
});
