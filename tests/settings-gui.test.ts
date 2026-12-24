// Settings dialog (redesign): the unlock bar, the section navigation, and the gated areas.
// These are static checks on public/index.html and public/app.js; they fail if an id is renamed on one side only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const js = readFileSync(join(root, "public/app.js"), "utf8");
const stateJs = readFileSync(join(root, "public/state.js"), "utf8"); // PR7-3: DOM decls moved to state.js

// The text between <fieldset data-gated ...> and its </fieldset>, one per gated fieldset.
function gatedBlocks(): string[] {
	const out: string[] = [];
	const re = /<fieldset data-gated[^>]*>/g;
	for (const m of html.matchAll(re)) {
		const end = html.indexOf("</fieldset>", m.index!);
		assert.ok(end > 0, "a gated fieldset is closed");
		out.push(html.slice(m.index!, end));
	}
	return out;
}

test("every element id that app.js looks up exists in index.html", () => {
	const ids = new Set<string>();
	for (const m of js.matchAll(/getElementById\("([^"]+)"\)/g)) ids.add(m[1]);
	assert.ok(ids.size > 60, `expected many ids, found ${ids.size}`);
	for (const id of ids) assert.match(html, new RegExp(`id="${id}"`), `missing #${id} in index.html`);
});

test("each settings section button has a panel with the same name", () => {
	const navNames = [...html.matchAll(/<button type="button" data-section="([a-z]+)"/g)].map((m) => m[1]);
	const panelNames = [...html.matchAll(/<section[^>]*data-panel="([a-z]+)"/g)].map((m) => m[1]);
	assert.deepEqual(navNames, ["general", "voice", "ai", "git", "machines", "mcp", "secrets", "folders", "about"]);
	assert.deepEqual([...panelNames].sort(), [...navNames].sort());
});

test("the unlock bar has the token form, the state line and the message line", () => {
	for (const id of ["unlockbar", "unlockstate", "unlockform", "unlocktoken", "unlockmsg"]) assert.match(html, new RegExp(`id="${id}"`));
	// GUI audit flip (same strength): reauth transport failures are reported, not discarded.
	assert.match(js, /void wsRequester\.request\(\{ type: "secrets\.reauth", token \}\)\.catch\(reportSaveError\)/);
});

test("every control that needs the app token sits inside a gated fieldset", () => {
	const blocks = gatedBlocks().join("\n");
	const gated = [
		"ttsurl", "stturl", "ttsEmotion", "ttsmodel", "ttspick", "ttsmodelhint", "ttssamplefile", "ttssampleupload", "ttssampledelete", // voice server addresses (audio-url: ttsUrl/sttUrl/ttsEmotion/ttsModel + voice sample)
		"voicekeys", "voicelabel", // Home Assistant keys (api-key-create, api-key-revoke)
		"keyinput", "keyclear", // AI key (auth-set, auth-clear)
		"gitremoteurl", // GitHub remote (git-remote)
		"portalkeygen", "portalscanhost", "portaladdsubmit", // remote machines (portal-keygen, portal-scan, portal-host-add)
		"mcpname", "mcpsubmit", // MCP servers (mcp-add, mcp-update)
		"secretslist", "secretname", "grantlist", // secrets (secrets-set, secrets-remove, secret-grant)
	];
	for (const id of gated) assert.match(blocks, new RegExp(`id="${id}"`), `#${id} must be behind the unlock`);
	assert.match(html, /id="ttssamplestatus"/, "the voice-sample status line exists in the Voice panel");
	assert.match(js, /ttsModel: ttsModelInput/, "saving the Voice panel sends the TTS model");
	assert.match(js, /fetch\("\/voice-sample", \{ method: "POST"/, "the sample upload posts to /voice-sample");
	assert.match(js, /fetch\("\/voice-sample", \{ method: "DELETE"/, "the sample remove deletes /voice-sample");
	for (const id of ["model", "limit", "maxturns"]) assert.doesNotMatch(blocks, new RegExp(`id="${id}"`), `#${id} needs no unlock`);
});

test("the nav is regrouped under General, Access, Folders and App headings", () => {
	// Cards 6B+6C: 6B regrouped the existing sections; 6C added the Folders group (heading, button, panel).
	const start = html.indexOf('<nav class="settings-nav"');
	assert.ok(start >= 0, "settings nav exists");
	const nav = html.slice(start, html.indexOf("</nav>", start));
	assert.equal([...nav.matchAll(/class="settings-nav-heading overline overline-faint"/g)].length, 4, "four group headings");
	const at = (needle: string) => nav.indexOf(needle);
	assert.ok(at(">General<") >= 0 && at(">General<") < at('data-section="general"'), "General heading precedes the general button");
	assert.ok(at('data-section="general"') < at('data-section="voice"') && at('data-section="voice"') < at(">Access<"), "voice stays in the General group");
	assert.ok(at(">Access<") >= 0 && at(">Access<") < at('data-section="ai"'), "Access heading precedes the ai button");
	assert.ok(at('data-section="ai"') < at('data-section="secrets"') && at('data-section="secrets"') < at(">Folders<"), "secrets stays in the Access group");
	assert.ok(at(">Folders<") >= 0 && at(">Folders<") < at('data-section="folders"'), "Folders heading precedes the folders button");
	assert.ok(at('data-section="folders"') < at(">App<"), "folders stays in its own group before App");
	assert.ok(at(">App<") >= 0 && at(">App<") < at('data-section="about"'), "App heading precedes the about button");
	assert.match(html, /<section data-panel="folders" class="settings-panel ws-panel" hidden>/, "the Folders panel exists (Card 6C)");
});

test("Sign out sits exactly once, at the bottom of the settings nav rather than in the dialog head", () => {
	assert.equal([...html.matchAll(/id="logout"/g)].length, 1, "id=logout occurs exactly once");
	const start = html.indexOf('<nav class="settings-nav"');
	const nav = html.slice(start, html.indexOf("</nav>", start));
	assert.ok(nav.includes('id="logout"'), "#logout is inside the settings nav");
	assert.ok(nav.indexOf('id="logout"') > nav.indexOf('data-section="about"'), "#logout follows the last section button");
	const head = html.slice(html.indexOf('<div class="settings-head">'), html.indexOf('<p class="muted settings-intro">'));
	assert.doesNotMatch(head, /id="logout"/, "#logout left the Settings header");
});

test("Card 4B: the header chip toggles the unlock bar, which starts hidden and is gated-scoped in app.js", () => {
	// Card 4B flips the old "bar starts hidden" entry point: #unlockchip in the Settings header is
	// the always-visible affordance (Locked / Unlocked m:ss via the existing applyUnlock timer),
	// and #unlockbar (ids kept verbatim) is the expanded form it toggles. It still starts hidden.
	assert.equal([...html.matchAll(/id="unlockchip"/g)].length, 1, "#unlockchip exists exactly once");
	assert.match(html, /<button id="unlockchip" type="button" aria-expanded="false">Locked<\/button>/, "the chip starts collapsed, reading Locked");
	const head = html.slice(html.indexOf('<div class="settings-head">'), html.indexOf('<p class="muted settings-intro">'));
	assert.ok(head.includes('id="unlockchip"') && head.indexOf('id="unlockchip"') < head.indexOf('id="globalclose"'), "the chip sits in the Settings header, before Close");
	for (const id of ["unlockbar", "unlockform", "unlocktoken", "unlockmsg"]) assert.match(html, new RegExp(`id="${id}"`), `#${id} is kept verbatim as the expanded form`);
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.match(stateJs, /const unlockChip = document\.getElementById\("unlockchip"\);/, "state.js grabs the chip element app.js wires");
	assert.match(js, /unlockChip\.onclick = \(\) => \{\s*unlockBar\.hidden = !unlockBar\.hidden;\s*unlockChip\.setAttribute\("aria-expanded", String\(!unlockBar\.hidden\)\);/, "the chip toggles the bar and syncs aria-expanded");
	assert.match(js, /unlockChip\.textContent = open \? `Unlocked \$\{fmtLeft\(appState.unlockUntil - Date\.now\(\)\)\}` : "Locked";/, "chip text: Locked, or Unlocked m:ss from the existing applyUnlock timer (no duplicate timer)");
	assert.match(html, /<section id="unlockbar"[^>]*\bhidden>/, "#unlockbar starts hidden (collapsed until the chip or a gated section opens it)");
	assert.match(stateJs, /gatedSettingsSections = new Set\(\["voice", "ai", "git", "machines", "mcp", "secrets", "folders"\]\)/, "the gated set incl. folders (Card 6C: a pushes-without-asking change and folder delete need the token; unchanged by Card 4B)"); // PR7-3 flip: decl in state.js
	assert.match(js, /unlockBar\.hidden = !gatedSettingsSections\.has\(name\)/, "showSettingsSection still hides the bar on ungated sections (the chip itself stays visible)");
	assert.match(js, /if \(msg\.reauth\) \{\s*unlockBar\.hidden = false;/, "a reauth error re-shows the bar");
	assert.match(stateJs, /settingsNav = \/\*\* @type \{NodeListOf<HTMLButtonElement>\} \*\/ \(document\.querySelectorAll\("\.settings-nav button\[data-section\]"\)\)/, "nav wiring must skip #logout so it cannot overwrite the Sign out handler"); // PR7-3 flip: decl in state.js
});

test("PR8-2: settings-list row buttons carry btn classes, destructive ones are danger", () => {
	const segment = (from: string, to: string) => {
		const start = js.indexOf(from);
		assert.ok(start >= 0, `${from} is in app.js`);
		const end = js.indexOf(to, start);
		assert.ok(end > start, `${from} is followed by ${to}`);
		return js.slice(start, end);
	};
	assert.ok(segment("function showApiKeys(", "voiceForm.onsubmit").includes('revoke.className = "btn btn-sm btn-danger"'), "Revoke is btn btn-sm btn-danger");
	assert.ok(segment("function showSecrets(", "secretsForm.onsubmit").includes('del.className = "btn btn-sm btn-danger"'), "secret Remove is btn btn-sm btn-danger");
	const mcp = segment("function showMcp(", 'document.getElementById("mcpform").onsubmit');
	assert.ok(mcp.includes('edit.className = "btn btn-sm"'), "MCP Edit is neutral btn btn-sm");
	assert.ok(mcp.includes('reconnect.className = "btn btn-sm"'), "MCP Reconnect is neutral btn btn-sm");
	assert.ok(mcp.includes('remove.className = "btn btn-sm btn-danger"'), "MCP Remove is btn btn-sm btn-danger");
});

test("the gated fieldsets are disabled until the unlock is open, and the page toggles them", () => {
	assert.match(js, /fs\.disabled = !open/);
	assert.match(js, /fieldset\[data-gated\]/);
	assert.match(html, /<fieldset data-gated disabled/);
});
