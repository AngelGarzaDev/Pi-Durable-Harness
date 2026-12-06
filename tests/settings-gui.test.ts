// Settings dialog (redesign): the unlock bar, the section navigation, and the gated areas.
// These are static checks on public/index.html and public/app.js; they fail if an id is renamed on one side only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const js = readFileSync(join(root, "public/app.js"), "utf8");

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
	const panelNames = [...html.matchAll(/<section class="settings-panel" data-panel="([a-z]+)"/g)].map((m) => m[1]);
	assert.deepEqual(navNames, ["general", "voice", "ai", "git", "machines", "mcp", "secrets", "about"]);
	assert.deepEqual([...panelNames].sort(), [...navNames].sort());
});

test("the unlock bar has the token form, the state line and the message line", () => {
	for (const id of ["unlockbar", "unlockstate", "unlockform", "unlocktoken", "unlockmsg"]) assert.match(html, new RegExp(`id="${id}"`));
	assert.match(js, /ws\.send\(JSON\.stringify\(\{ type: "secrets-reauth", token \}\)\)/);
});

test("every control that needs the app token sits inside a gated fieldset", () => {
	const blocks = gatedBlocks().join("\n");
	const gated = [
		"audiourl", // voice server address (audio-url)
		"voicekeys", "voicelabel", // Home Assistant keys (api-key-create, api-key-revoke)
		"keyinput", "keyclear", // AI key (auth-set, auth-clear)
		"gitremoteurl", // GitHub remote (git-remote)
		"portalkeygen", "portalscanhost", "portaladdsubmit", // remote machines (portal-keygen, portal-scan, portal-host-add)
		"mcpname", "mcpsubmit", // MCP servers (mcp-add, mcp-update)
		"secretslist", "secretname", "grantlist", // secrets (secrets-set, secrets-remove, secret-grant)
	];
	for (const id of gated) assert.match(blocks, new RegExp(`id="${id}"`), `#${id} must be behind the unlock`);
	for (const id of ["model", "limit", "maxturns"]) assert.doesNotMatch(blocks, new RegExp(`id="${id}"`), `#${id} needs no unlock`);
});

test("the gated fieldsets are disabled until the unlock is open, and the page toggles them", () => {
	assert.match(js, /fs\.disabled = !open/);
	assert.match(js, /fieldset\[data-gated\]/);
	assert.match(html, /<fieldset data-gated disabled/);
});
