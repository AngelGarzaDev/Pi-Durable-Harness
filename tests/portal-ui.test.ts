// Remote-machines panel (P5): every element id that app.js looks up must exist in index.html, and the
// panel must be wired to the WebSocket messages the server answers.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const js = readFileSync(join(root, "public/app.js"), "utf8");
const stateJs = readFileSync(join(root, "public/state.js"), "utf8"); // PR7-3: DOM decls moved to state.js

test("every portal element id used by app.js exists in index.html", () => {
	const used = new Set<string>();
	// PR7-3 flip: portal element decls moved app.js -> state.js; count ids across both files.
	for (const m of (js + stateJs).matchAll(/getElementById\("(portal[a-z]*)"\)/g)) used.add(m[1]);
	assert.ok(used.size >= 15, `expected many portal ids, found ${used.size}`);
	for (const id of used) assert.match(html, new RegExp(`id="${id}"`), `missing #${id} in index.html`);
});

test("the portal panel sends only the message types the server accepts", () => {
	const sent = [...js.matchAll(/portalSend\(\{ type: "([a-z-]+)"/g)].map((m) => m[1]);
	const accepted = ["portal-status", "portal-keygen", "portal-scan", "portal-host-add", "portal-host-remove", "portal-test"];
	for (const t of new Set(sent)) assert.ok(t === "secrets-reauth" || accepted.includes(t), `unexpected ${t}`);
});

test("the panel handles every reply type the server sends", () => {
	// PR7-5 flip (same-strength): dispatch is the HANDLERS table + named handler fns now, not msg.type === arms.
	for (const [t, fn] of [["portal", "onPortalMessage"], ["portal-scan", "onPortalScanMessage"], ["portal-test", "onPortalTestMessage"]] as const) {
		assert.match(js, new RegExp(`"${t}": ${fn}`), `${t} routes in HANDLERS`);
		assert.match(js, new RegExp(`function ${fn}\\(msg\\)`), `${fn} is defined`);
	}
});

test("PR8-2: portal host row buttons carry btn classes, Remove is danger", () => {
	const portal = js.slice(js.indexOf("function showPortal("), js.indexOf("function showPortalScan"));
	assert.ok(portal.includes('test.className = "btn btn-sm"'), "Test is neutral btn btn-sm");
	assert.ok(portal.includes('remove.className = "btn btn-sm btn-danger"'), "Remove is btn btn-sm btn-danger");
});

test("the key and host controls are disabled until re-authentication", () => {
	assert.match(js, /\/\*\* @type \{HTMLButtonElement\} \*\/ \(document\.getElementById\("portalkeygen"\)\)\)\.disabled = !info\.reauthed/);
	assert.match(js, /remove\.disabled = !info\.reauthed/);
	assert.match(js, /\/\*\* @type \{HTMLButtonElement\} \*\/ \(document\.getElementById\("portaladdsubmit"\)\)\)\.disabled = !info\.reauthed/);
});
