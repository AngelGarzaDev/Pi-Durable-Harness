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
const stateJs = readFileSync(join(root, "public/state.js"), "utf8");

test("the standalone workspace dialog is gone from public/", () => {
	for (const [name, src] of [["index.html", html], ["app.js", js], ["app.css", css]] as const) {
		assert.doesNotMatch(src, /wsdlg/, `${name} must not reference wsdlg`);
	}
	assert.match(html, /<section data-panel="folders" class="settings-panel ws-panel" hidden>/, "the Folders panel replaces the dialog");
});

test("openWorkspace opens Settings at the Folders panel through the guarded openSettings seam", () => {
	assert.match(js, /function openSettings\(\) \{\s*closeChatsDrawer\(false\);\s*if \(!globalDlg\.open\) \{\s*globalDlg\.showModal\(\);\s*sendMsg\(\{ type: "api-key.list" \}\);/, "openSettings closes the chats drawer first (PR7-2)");
	assert.match(js, /document\.getElementById\("globalbtn"\)\.onclick = \(\) => openSettings\(\);/, "the sidebar Settings buttons uses the same guarded seam");
	assert.match(js, /function openWorkspace\(folder\) \{\s*openSettings\(\);\s*showSettingsSection\("folders"\);/);
	assert.match(js, /function loadWorkspace\(folder\) \{[\s\S]*?wsFolderBody\.hidden = false;/, "loading a folder shows the panel body");
	// GUI audit flip (same strength): transport failures are reported via reportSaveError, not discarded.
	assert.match(js, /void wsRequester\.request\(\{ type: "workspace\.get", folder \}\)\.catch\(reportSaveError\);/);
	assert.match(js, /void wsRequester\.request\(\{ type: "workspace\.agents-get", folder \}\)\.catch\(reportSaveError\);/);
	assert.match(js, /btn\.onclick = async \(\) => \{[\s\S]*?wsFormsDirty\(\) && !\(await confirmAction\(\{ title: "Discard unsaved folder changes\?"[\s\S]*?appState\.wsFolder = folder; showSettingsSection\("folders"\); loadWorkspace\(folder\);/, "a per-folder nav button loads its folder without reopening anything (Card 4C), routing through the dirty-discard confirmation (reviewer MEDIUM)");
	assert.match(js, /\[\.\.\.\/\*\* @type \{NodeListOf<HTMLElement>\} \*\/ \(document\.querySelectorAll\("\.settings-nav button\[data-folder\]"\)\)\]\.find\(\(b\) => b\.dataset\.folder === folder\)\?\.focus\(\);/, "openWorkspace focuses the folder's nav button");
	assert.doesNotMatch(js, /wsfolderselect|wsFolderSelect/, "the #wsfolderselect picker is gone (Card 4C)");
	assert.doesNotMatch(html, /wsfolderselect/, "no wsfolderselect in index.html either");
});

test("folder-deleted and folder-renamed stay inside the panel instead of closing a dialog", () => {
	// PR7-5 flip (same-strength): the folder-deleted arm is now onFolderDeletedMessage routed by the HANDLERS key.
	assert.match(js, /"folder-deleted": onFolderDeletedMessage/, "folder-deleted routes in HANDLERS");
	assert.match(js, /function onFolderDeletedMessage\(msg\) \{\s*if \(msg\.folder === appState.wsFolder\) \{ appState\.wsFolder = null; syncFolderNav\(\); \}/, "deleting the open folder clears to the empty state in-panel");
	assert.match(js, /if \(msg\.folder === appState\.wsFolder\) \{ appState\.wsFolder = msg\.newFolder; syncFolderNav\(\); if \(!wsFormsDirty\(\)\) loadWorkspace\(msg\.newFolder\); else wsTitle\.textContent = "Folder settings \/workspace\/" \+ msg\.newFolder; \}/, "renaming the open folder refetches it under the new name unless the forms are dirty (reviewer MEDIUM: unsaved edits are kept, only the title follows the rename)");
	assert.doesNotMatch(js, /if \(globalDlg\.open && appState.wsFolder\) \{[^}]*wsCfgMsg/, "PR1-2: a generic error carries no owning form, so it no longer sprays into the folder forms (the toast is the sink)");
	// GUI audit flip (same strength): Close goes through the dirty guard (asks before abandoning unsaved folder edits).
	assert.match(js, /document\.getElementById\("wsclose"\)\.onclick = \(\) => void closeSettingsWithDirtyGuard\(\);/, "Close closes Settings through the dirty guard");
});

test("the picker state is initialized above renderChats (no TDZ on the init-time render)", () => {
	// PR7-3 flip: wsFolder is now an appState entry in state.js; module evaluation evaluates state.js
	// (the import) before app.js runs renderChats, so initialization-before-first-call holds by construction.
	assert.ok(stateJs.includes("\twsFolder: null,"), "appState.wsFolder is declared once (appState container)");
	assert.ok(js.includes('from "./state.js"'), "app.js imports state.js before any top-level call");
	assert.ok(js.indexOf("function syncFolderNav()") < js.indexOf("function renderChats"), "syncFolderNav is defined above renderChats");
	assert.match(js, /settingsFolderOptions\(appState.lastGroups\)/, "the nav folders derive from the last chats groups (exclusions unchanged: \"\" and chat-<digits>)");
	assert.match(js, /if \(appState.wsFolder && !folders\.includes\(appState.wsFolder\)\) \{[\s\S]*?btn\.dataset\.folder = appState.wsFolder;/, "a renamed folder not yet in the rebuilt folders shows as a temporary nav button");
	assert.match(js, /if \(folders\.length === 0\) appState.wsFolder = null;[\s\S]*?wsFolderBody\.hidden = true;/, "the empty state hides the body when there are no folders");
	assert.match(js, /appState.lastGroups = groups;/, "renderChats remembers its groups for the nav");
});

test("Card 4C: one generated nav button per folder replaces #wsfolderselect", () => {
	assert.doesNotMatch(html, /wsfolderselect/, "the panel picker select is removed");
	assert.doesNotMatch(js, /wsfolderselect|wsFolderSelect|syncFolderSelect/, "no picker wiring remains; syncFolderSelect was renamed to syncFolderNav");
	assert.equal([...html.matchAll(/id="wsfoldernav"/g)].length, 1, "#wsfoldernav exists exactly once, inside the Folders nav group");
	const nav = html.slice(html.indexOf('<div class="settings-nav-heading overline overline-faint">Folders</div>'), html.indexOf('<div class="settings-nav-heading overline overline-faint">App</div>'));
	assert.ok(nav.includes('id="wsfoldernav"'), "the generated per-folder buttons live in the Folders group");
	assert.ok(nav.indexOf('data-section="folders"') < nav.indexOf('id="wsfoldernav"'), "per-folder buttons appState.follow the generic Folders button");
	assert.doesNotMatch(html.slice(html.indexOf('<section data-panel="folders"'), html.indexOf('<section class="settings-panel" data-panel="about"')), /wsfolderselect/, "the Folders panel itself has no folder picker");
	assert.match(js, /const btn = document\.createElement\("button"\);\s*btn\.type = "button";\s*btn\.dataset\.section = "folders";\s*btn\.dataset\.folder = folder;\s*btn\.textContent = folder;/, "buttons are <button data-section=\"folders\" data-folder=\"NAME\">Name</button>");
	assert.match(js, /btn\.classList\.toggle\("active", foldersShown && folder === appState.wsFolder\);/, "the appState.current folder's button is active");
	assert.match(js, /name === "folders" && b\.dataset\.folder === appState.wsFolder/, "showSettingsSection syncs the generated buttons' active class");
	assert.match(js, /assertFolderNav|syncFolderNav\(\);/);
	assert.match(js, /wsFolderNav\.appendChild\(folderNavButton\(folder, foldersShown\)\)/, "one button per settingsFolderOptions(appState.lastGroups) folder");
});

test('"Use global" wording: selects and inherited-value placeholders (D8)', () => {
	assert.match(js, /fillModelSelect\(wsModel, appState.current\?\.models \?\? \[\], "Use global"\)/);
	assert.match(js, /fillThinkingSelect\(wsThinking, undefined, "Use global"\)/);
	assert.ok(js.includes("Use global (${appState.current.settings.contextLimit})"), "context limit placeholder names the inherited value");
	assert.ok(js.includes("Use global (${appState.current.settings.maxTurns})"), "max turns placeholder names the inherited value");
	assert.doesNotMatch(js, /Global default/, "the old Global default wording is gone");
	assert.equal([...html.matchAll(/placeholder="Use global"/g)].length, 2, "both number inputs carry the static Use global placeholder");
	assert.ok(html.includes('<label title="Compact at this many tokens. A folder, or a chat\'s own model, may override it for its chats."><span class="flabel">Context limit</span>'), "the global Context limit label names the folder/chat override hierarchy");
});

test("the Folders panel is gated: the unlock bar shows there (pushes change + folder delete need the token)", () => {
		// PR7-3 flip (same-strength): declaration moved app.js -> state.js; assert reads state.js text.
	assert.match(stateJs, /gatedSettingsSections = new Set\(\["voice", "ai", "git", "machines", "mcp", "secrets", "folders"\]\)/);
});

test("Card 4B: the lock chip toggles #unlockbar and its text follows applyUnlock", () => {
	assert.equal([...html.matchAll(/id="unlockchip"/g)].length, 1, "#unlockchip exists exactly once, in the Settings header");
	assert.match(html, /<button id="unlockchip" type="button" aria-expanded="false">Locked<\/button>/);
	for (const id of ["unlockbar", "unlockform", "unlocktoken", "unlockmsg"]) assert.match(html, new RegExp(`id="${id}"`), `#${id} kept verbatim (the bar is the appState.expanded form)`);
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /const unlockChip = document\.getElementById\("unlockchip"\);/);
	assert.match(js, /unlockChip\.onclick = \(\) => \{\s*unlockBar\.hidden = !unlockBar\.hidden;\s*unlockChip\.setAttribute\("aria-expanded", String\(!unlockBar\.hidden\)\);/, "chip click toggles the bar and syncs aria-expanded");
	assert.match(js, /unlockChip\.textContent = open \? `Unlocked \$\{fmtLeft\(appState.unlockUntil - Date\.now\(\)\)\}` : "Locked";/, "Locked when locked; Unlocked m:ss while unlocked, from the existing applyUnlock interval");
	assert.match(js, /setInterval\(\(\) => \{\s*if \(!appState.unlockUntil\) return;/, "the existing one-second unlock timer is reused, not duplicated");
	assert.match(js, /unlockBar\.hidden = !gatedSettingsSections\.has\(name\)/, "bar visibility stays gated in showSettingsSection (chip always visible)");
	assert.match(css, /#unlockchip \{[^}]*var\(--surface-2\)/, "chip styled from existing tokens");
});

test("Card 4B: folder forms snapshot on fill, dirty shows Discard, Discard reloads via loadWorkspace", () => {
	assert.match(html, /<button id="wsdiscard" type="button" class="btn" hidden>Discard<\/button>/, "#wsdiscard exists, hidden until dirty");
	const footer = html.slice(html.indexOf('<div id="wsfooter">'), html.indexOf('id="wssaveall"'));
	assert.ok(footer.indexOf('id="wsdiscard"') >= 0 && footer.indexOf('id="wsdiscard"') >= 0 && html.indexOf('id="wsdiscard"') < html.indexOf('id="wssaveall"'), "#wsdiscard sits in #wsfooter before Save");
	assert.match(js, /function wsFormValues\(\) \{\s*return JSON\.stringify\(\[\.\.\.\/\*\* @type \{NodeListOf<HTMLElement & \{ name: string; value: string; checked\?: boolean \}>\} \*\/ \(document\.querySelectorAll\("#wscfgform input, #wscfgform select, #wscfgform textarea, #wsagentsform input, #wsagentsform select, #wsagentsform textarea"\)\)\]\.map\(\(el\) => \[el\.name \|\| el\.id, el\.value, el\.checked\]\)\);/, "snapshot = JSON of [field name, value, checked] over inputs/selects/textareas");
	const fillSlice = (from: string, to: string) => js.slice(js.indexOf(from), js.indexOf(to, js.indexOf(from)));
	assert.ok(fillSlice("function showWorkspace(msg)", 'document.getElementById("wsdelete")').includes("snapshotWsForms();"), "showWorkspace re-snapshots (clears dirty)");
	assert.ok(fillSlice("function showWorkspaceAgents(msg)", 'document.getElementById("wsclose")').includes("snapshotWsForms();"), "showWorkspaceAgents re-snapshots (clears dirty)");
	assert.match(js, /wsFolderBody\.addEventListener\("input", updateWsDirty\);\s*wsFolderBody\.addEventListener\("change", updateWsDirty\);/, "one delegated input+change listener on #wsfolderbody");
	assert.match(js, /wsFooter\.classList\.toggle\("dirty", dirty\);\s*wsDiscard\.hidden = !dirty;/, "dirty toggles #wsfooter.dirty and #wsdiscard");
	assert.match(js, /wsDiscard\.onclick = \(\) => \{ if \(appState.wsFolder\) loadWorkspace\(appState.wsFolder\); \};/, "Discard reloads via loadWorkspace(appState.wsFolder); no new message type");
	assert.match(css, /#wsfooter\.dirty \{ border-top-color: var\(--accent\); \}/, "dirty footer emphasis uses existing tokens");
	assert.match(css, /#wsfooter\.dirty #wssaveall \{[^}]*font-weight: 700;/, "Save is emphasised while dirty");
});
