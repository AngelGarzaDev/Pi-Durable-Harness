// Guarded storage reads (public/storage-parse.js): corrupt or blocked localStorage must never
// blank the app at import time. state.js is DOM-bound, so the pure helper is tested directly
// and the wiring in state.js/app.js is pinned by source checks here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
// @ts-expect-error browser module, plain JS
import * as s from "../public/storage-parse.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

test("parseStringSet keeps only string entries of a JSON array", () => {
	assert.deepEqual([...s.parseStringSet('["a","b","a"]')], ["a", "b"]);
	assert.deepEqual([...s.parseStringSet('["a",1,null,"b"]')], ["a", "b"]);
});

test("parseStringSet falls back to an empty set for missing/corrupt/non-array values", () => {
	for (const raw of [null, undefined, "", "{broken", '"just a string"', '{"a":1}', "42", "null"]) {
		assert.equal(s.parseStringSet(raw).size, 0, `raw=${String(raw)}`);
	}
});

test("tryLocalGet returns null instead of throwing when storage is unavailable", () => {
	// Node has no localStorage: the bare reference throws ReferenceError inside the guard.
	assert.equal(s.tryLocalGet("pdw.anything"), null);
});

test("tryLocalSet returns false instead of throwing when storage is unavailable", () => {
	assert.equal(s.tryLocalSet("pdw.anything", "1"), false);
});

test("app.js persists best-effort state through tryLocalSet, not bare setItem in handlers", () => {
	const app = read("public/app.js");
	assert.match(app, /tryLocalSet\(collapsedKey, JSON\.stringify\(\[\.\.\.appState\.collapsed\]\)\)/);
	assert.match(app, /tryLocalSet\(expandedKey, JSON\.stringify\(\[\.\.\.appState\.expanded\]\)\)/);
	assert.match(app, /tryLocalSet\("pdw\.debug", debugMetricsBox\.checked \? "1" : "0"\)/);
	assert.match(app, /tryLocalSet\("pdw\.notify", notifyBox\.checked \? "1" : "0"\)/);
	assert.match(app, /tryLocalSet\("pdw\.notify", "0"\)/);
	assert.match(app, /tryLocalSet\("pdw\.notify", "1"\)/);
	assert.doesNotMatch(app, /localStorage\.setItem\((collapsedKey|expandedKey|"pdw\.debug"|"pdw\.notify")/);
});

test("import-time storage reads in state.js/app.js go through the guard", () => {
	const state = read("public/state.js");
	assert.match(state, /parseStringSet\(tryLocalGet\(collapsedKey\)\)/);
	assert.match(state, /parseStringSet\(tryLocalGet\(expandedKey\)\)/);
	assert.doesNotMatch(state, /JSON\.parse\(localStorage\.getItem/);
	const app = read("public/app.js");
	assert.doesNotMatch(app, /setChatWidth\(parseChatWidth\(localStorage\.getItem/);
	assert.doesNotMatch(app, /localStorage\.getItem\("pdw\.(debug|notify)"\)/);
	assert.match(app, /tryLocalGet\(CHAT_WIDTH_KEY\)/);
	assert.match(app, /tryLocalGet\("pdw\.debug"\)/);
	assert.match(app, /tryLocalGet\("pdw\.notify"\)/);
});

test("login: a rejected fetch shows an error instead of sticking on Signing in", () => {
	const login = read("public/login.js");
	assert.match(login, /catch/, "fetch rejection is caught");
	assert.match(login, /Could not reach the server|Sign-in failed/, "error message shown on rejection");
});

test("api: sendMsg returns false on a non-open socket so callers keep their input", () => {
	const api = read("public/api.js");
	assert.match(api, /readyState !== 1\) return false;/, "sendMsg reports not-sent on a non-open socket (OPEN is literal 1, no WebSocket global)");
	assert.match(api, /throw new Error\("socket not open"\)/, "the wsRequester sender throws so pending requests reject immediately instead of timing out");
	assert.match(api, /try \{\s*appState\.ws\.send\(JSON\.stringify\(\{ \.\.\.obj, requestId \}\)\);\s*\} catch \{\s*return false;/, "a CLOSING socket rejecting the frame between check and send also reports not-sent");
});

test("panel saves: no wsRequester promise is left with a silent empty catch in app.js", () => {
	const app = read("public/app.js");
	assert.doesNotMatch(app, /\.catch\(\(\) => \{\}\)/, "every panel-save rejection is reported (reportSaveError), reverted, or statused");
	assert.match(app, /function reportSaveError\(err\) \{/, "the shared transport-failure reporter exists");
	assert.match(app, /\.catch\(reportSaveError\)/, "panel saves report transport failures instead of discarding them");
	assert.match(app, /if \(toggleSaveIsCurrent\("review", seq\) && reviewBox\.checked === on\) reviewBox\.checked = !on;/, "an optimistic toggle reverts when its save fails (sequence-guarded against the ABA race)");
});

test("audio save: a transport failure releases the audioSaving flag", () => {
	const app = read("public/app.js");
	assert.match(app, /audio\.url[\s\S]*?appState\.audioSaving = false;/, "the audio.url catch clears audioSaving (server replies clear it in their branch)");
});

test("schedule form: the prompt clears only after the server accepts the add", () => {
	const app = read("public/app.js");
	assert.match(app, /schedule\.add[\s\S]*?\.then\(\(\) => \{[\s\S]*?schedText\.value = "";/, "schedText is cleared in the success continuation, not synchronously");
	assert.match(app, /if \(schedText\.value\.trim\(\) === content\) schedText\.value = "";/, "text typed after submit is not wiped by a late success");
});

test("copy buttons: a pending reset timer is cleared before re-arming", () => {
	assert.match(read("public/views/markdown-view.js"), /clearTimeout\(copyTimer\)/);
	assert.match(read("public/app.js"), /clearTimeout\(copyTimer\)/);
});
