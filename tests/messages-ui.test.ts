// Per-form status spans (UI PR1-2): the 17 form-owned message elements carry .form-status + data-tone="info",
// tone colours come from the existing :root tokens, and the generic error handler no longer sprays one message
// into every form (the toast is the sink; only the unlock and audio-save branches keep a formStatus write).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const html = readFileSync(join(root, "public/index.html"), "utf8");
const css = readFileSync(join(root, "public/app.css"), "utf8");
const js = readFileSync(join(root, "public/app.js"), "utf8");
const stateJs = readFileSync(join(root, "public/state.js"), "utf8");
const apiJs = readFileSync(join(root, "public/api.js"), "utf8");

const IDS = [
	"newmsg", "unlockmsg", "settings-msg", "audiomsg2", "voicemsg", "keymsg", "gitremotemsg",
	"portalmsg", "mcpmsg", "secretsmsg", "wscfgmsg", "wsagentsmsg",
	"wsrenamemsg", "wsdeletemsg", "instrmsg", "schedmsg",
];

test("each of the 16 per-form status ids appears exactly once with the form-status class and data-tone", () => {
	for (const id of IDS) {
		const n = [...html.matchAll(new RegExp(`id="${id}"`, "g"))].length;
		assert.equal(n, 1, `#${id} should appear once, found ${n}`);
		const tag = html.match(new RegExp(`<[^>]*id="${id}"[^>]*>`))?.[0] ?? "";
		assert.match(tag, /class="[^"]*\bform-status\b/, `#${id} carries the form-status class`);
		assert.match(tag, /data-tone="info"/, `#${id} starts at data-tone="info"`);
	}
});

test("the form-status tone colours come from the existing :root tokens", () => {
	assert.match(css, /\.form-status\[data-tone="error"\] \{ color: var\(--error-fg\); \}/);
	assert.match(css, /\.form-status\[data-tone="warn"\] \{ color: var\(--notice-fg\); \}/);
	assert.match(css, /\.form-status\[data-tone="ok"\] \{ color: var\(--ok\); \}/);
});

test("no per-id colour rule can outrank the form-status tone colours (specificity trap)", () => {
	// An ID selector (1,0,0) beats .form-status[data-tone] (0,2,0): the muted default must come from the .muted class.
	for (const id of ["newmsg", "settings-msg", "instrmsg", "schedmsg", "keymsg"]) {
		assert.doesNotMatch(css, new RegExp(`#${id}\\s*\\{[^}]*\\bcolor\\s*:`), `#${id} must not carry its own color:`);
	}
});

test("the generic error handler no longer sprays its message into every form", () => {
	for (const v of ["newMsg", "settingsMsg", "keyMsg", "mcpMsg", "portalMsg", "secretsMsg", "instrMsg", "wsCfgMsg", "wsAgentsMsg", "wsDeleteMsg", "wsRenameMsg"]) {
		assert.ok(!js.includes(`${v}.textContent = msg.message`), `no spray write to ${v}`);
	}
	// The toast stays the sink, and the two origin-known branches keep their form write.
	// PR3-4 flip (same strength): direct failures now arrive as result replies; the generic
	// branch derives errText (result error / fan-out message) and toasts/routes that.
	assert.ok(js.includes('const errText = msg.type === "result" ? msg.error : msg.message;'), "the generic branch derives errText from result or fan-out error");
	assert.ok(js.includes('toast(errText, "error")'), "the generic error still toasts");
	assert.ok(js.includes('formStatus(unlockMsg, errText, "error")'), "unlock problems still land on the unlock span");
	assert.ok(js.includes('formStatus(audioUrlMsg, msg.type === "result" ? msg.error : msg.message, "error")'), "a failed audio save still lands on audiomsg2");
});

// PR1-3: the styled confirm dialog replaces every native dialog; no browser module may call one.
test("no public/*.js file calls a native confirm or prompt dialog", () => {
	// Scope: public/*.js recursively (PR7-2 views/ included; vendor/ bundles are third-party and out of scope).
	const dir = join(root, "public");
	const names: string[] = [];
	const collect = (d: string, prefix = ""): void => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			if (prefix === "" && e.name === "vendor") continue;
			const rel = prefix ? `${prefix}/${e.name}` : e.name;
			if (e.isDirectory()) collect(join(d, e.name), rel);
			else if (e.isFile() && e.name.endsWith(".js")) names.push(rel);
		}
	};
	collect(dir);
	for (const name of names.sort()) {
		const lines = readFileSync(join(dir, name), "utf8").split("\n");
		lines.forEach((line, i) => {
			assert.doesNotMatch(line, /\bconfirm\(|\bprompt\(/, `${name}:${i + 1}: native dialog call: ${line.trim()}`);
		});
	}
});

test("app.js writes the 16 spans only through formStatus", () => {
	const vars = ["newMsg", "unlockMsg", "settingsMsg", "audioUrlMsg", "voiceMsg", "keyMsg", "gitRemoteMsg", "portalMsg", "mcpMsg", "secretsMsg", "wsCfgMsg", "wsAgentsMsg", "wsRenameMsg", "wsDeleteMsg", "instrMsg", "schedMsg"];
	for (const v of vars) assert.ok(!js.includes(`${v}.textContent`), `no direct textContent write to ${v}`);
	assert.match(js, /function formStatus\(target, text, tone = "info"\)/);
	assert.ok(js.includes('target?.classList?.contains("form-status")'), "the helper accepts a form-status span directly");
	assert.ok(js.includes('target?.querySelector?.(".form-status")'), "the helper accepts a form holding one");
});

test("pending form-status texts are tracked and cleared on a generic error", () => {
	// PR7-3 flip: the Set declaration moved app.js -> state.js.
	assert.ok(stateJs.includes("const pendingFormStatusEls = new Set();"), "pending form-status spans are tracked in a Set (state.js)");
	const formStatusStart = js.indexOf('function formStatus(target, text, tone = "info")');
	const clearStart = js.indexOf("function clearPendingFormStatuses()");
	assert.ok(formStatusStart >= 0 && clearStart > formStatusStart, "formStatus is defined before clearPendingFormStatuses");
	const formStatusSegment = js.slice(formStatusStart, clearStart);
	assert.ok(formStatusSegment.includes('typeof text === "string" && text.endsWith("…")'), "formStatus recognises a pending text");
	assert.ok(formStatusSegment.includes("pendingFormStatusEls.add(el)"), "a pending text tracks its span");
	assert.ok(formStatusSegment.includes("pendingFormStatusEls.delete(el)"), "a non-pending text untracks its span");
	assert.ok(js.includes("function clearPendingFormStatuses()"), "the pending-clear helper exists");
	assert.ok(js.includes('formStatus(el, "")'), "clearing a pending span goes through formStatus");
	const toastIdx = js.indexOf('toast(errText, "error")');
	const clearCallIdx = js.indexOf("clearPendingFormStatuses();", toastIdx);
	assert.ok(toastIdx >= 0, "the generic error still toasts");
	assert.ok(clearCallIdx > toastIdx, "the generic error clears pending form statuses after toasting");
});

test("every client request goes through sendMsg, which stamps the requestId", () => {
		// PR7-4 flip (same-strength): socket layer moved app.js -> api.js; assert reads api.js text.
	assert.ok(apiJs.includes("function sendMsg(obj) {"), "sendMsg is defined (api.js)");
	assert.equal([...apiJs.matchAll(/ws\.send\(JSON\.stringify\(/g)].length, 1, "the only raw ws.send(JSON.stringify(...)) is inside sendMsg (api.js)");
	assert.ok(apiJs.includes("ws.send(JSON.stringify({ ...obj, requestId }))"), "sendMsg sends the stamped object (api.js)");
	assert.ok(!js.includes('ws.send(JSON.stringify({ type:'), "no call site sends a raw literal any more");
	assert.ok(apiJs.includes('typeof globalThis.crypto?.randomUUID === "function"'), "ids come from crypto.randomUUID when available (api.js)"); // PR7-4 flip
});

test("sendMsg stamps ids and no write-only pending registry remains (review fix)", () => {
	// Review flip (same strength): the PR3-2 pendingRequests Map was write-only (set/
	// delete/clear, never read) and leaked one entry per no-reply request (submit/abort
	// successes send no direct reply); it is removed. The wsRequester tests below pin
	// the real pending tracking (settle in handleMessage, rejectAll on close).
	assert.ok(!js.includes("pendingRequests"), "the dead registry is gone entirely");
	assert.ok(apiJs.includes("ws.send(JSON.stringify({ ...obj, requestId }))"), "sendMsg still stamps the correlation id (api.js)");
});

test("messages-ui PR3-3: app.js sends canonical names (chat.delete), legacy send literal gone", () => {
	assert.ok(js.includes('sendMsg({ type: "chat.delete"'), "footer delete sends the canonical chat.delete");
	assert.ok(!js.includes('sendMsg({ type: "delete"'), "no legacy delete send remains in app.js");
});

test("messages-ui PR3-3: builder modules return canonical message types", () => {
	const ask = readFileSync(join(root, "public/views/ask-view.js"), "utf8");
	const push = readFileSync(join(root, "public/views/push-view.js"), "utf8");
	assert.ok(ask.includes('{ type: "question.answer"'), "ask-view answers with canonical question.answer");
	assert.ok(push.includes('{ type: "push.decide"'), "push-view decides with canonical push.decide");
});

test("messages-ui PR3-4: the result kind branch routes push, answer and api-key failures", () => {
	assert.ok(js.includes('msg.type === "result" && msg.kind'), "kind branch exists");
	assert.ok(js.includes('msg.kind === "push" && !msg.ok'), "push routing");
	assert.ok(js.includes('msg.kind === "answer" && !msg.ok'), "answer routing");
	assert.ok(js.includes('msg.kind === "api-key" && !msg.ok'), "api-key routing");
});

test("messages-ui PR3-4: voice error routing accepts result replies (stt/tts/audio/retired)", () => {
	// PR7-3 flip: voice lets are appState.* now (bare single-name flags still match as substrings).
	for (const flag of ["appState.retiredTtsGen !== null && appState.retiredTtsGen === appState.ttsGen", "appState.sttPending", "appState.ttsPending", "appState.ttsLate && !appState.ttsPending", "appState.audioSaving"]) {
		assert.ok(js.includes(`(msg.type === "result" || msg.type === "error") && ${flag}`), "result accepted for " + flag);
	}
});

test("messages-ui PR3-4: deleted result-family consumer types are gone from app.js", () => {
	for (const gone of ["answer-result", "push-result", "delegate-cancel-result", "api-key-error"]) {
		assert.ok(!js.includes(`msg.type === "${gone}"`), gone + " has no consumer branch");
	}
});

test("messages-ui PR3-5: app.js builds the ws-request requester on the shared id generator", () => {
	assert.ok(apiJs.includes('from "./ws-request.js"'), "api.js imports the requester module");
	// PR7-3 flip: ws is appState.ws now.
	assert.ok(apiJs.includes('createWsRequester((data) => { if (appState.ws?.readyState !== 1) throw new Error("socket not open"); appState.ws.send(data); }, makeRequestId)'), "requester bound to the live socket send (throws when not open so pending requests reject fast) and sendMsg's id generator (api.js)");
	assert.ok(apiJs.includes("function makeRequestId()"), "one id generator shared by sendMsg and the requester (api.js)");
});

test("messages-ui PR3-5: handleMessage settles pending promises from stamped replies", () => {
	assert.ok(js.includes("wsRequester.settle(msg)"), "every incoming reply settles its pending request");
	assert.ok(!js.includes("pendingRequests.delete"), "review flip: the removed registry has no settle site either");
});

test("messages-ui PR3-5: socket close rejects all pending panel promises", () => {
	assert.ok(apiJs.includes('wsRequester.rejectAll(new Error("Connection closed."))'), "onclose rejects pending requests instead of leaving them hanging (api.js)");
});

test("messages-ui PR3-5: opted-in panels send through wsRequester.request (fire-and-forget unchanged)", () => {
	const converted = js.split("void wsRequester.request(").length - 1;
	assert.ok(converted >= 30, "settings/secrets/portal/mcp/folders/schedules/voice-keys panels converted, got " + converted);
	assert.ok(js.includes("function portalSend(payload) { void wsRequester.request(payload).catch(reportSaveError); }"), "the portal panel sends through the requester and reports transport failures (GUI audit: silent catches removed)");
	assert.ok(js.includes('sendMsg({ type: "chat.submit"'), "chat-core fire-and-forget sends untouched");
});

test("WA-3: thinking blocks become expanded rows; interim is Note, final is Answer", () => {
	assert.ok(js.includes('b.type === "thinking"'), "thinking blocks become items");
	assert.ok(js.includes('b.type === "redacted_thinking"'), "redacted thinking blocks become items");
	assert.ok(js.includes("Thinking (hidden by the provider)"), "redacted thinking shows the hidden label");
	assert.ok(js.includes('typeof b.thinking === "string" && b.thinking.trim() ? b.thinking : typeof b.text === "string" ? b.text : ""'), "empty .thinking falls back to .text instead of an empty row");
	assert.ok(js.includes('if (thinkText.trim()) result.push({ cls: "thinking"'), "empty/whitespace-only thinking produces no row (no zero-lines Thinking)");
	assert.ok(!js.includes("lines: thinkText ? thinkText.split"), "old unconditional zero-lines thinking form is gone");
	assert.ok(js.includes('it.cls === "thinking"'), "the builder renders a thinking row");
	assert.ok(js.includes('det.className = "thinking-row"'), "thinking detail is a details row");
	const thinkingAt = js.indexOf('det.className = "thinking-row"');
	const reportAt = js.indexOf('det.className = "subagent-report-row"');
	assert.ok(thinkingAt > -1 && reportAt > thinkingAt, "thinking and subagent-report builder branches both present, thinking first");
	assert.ok(js.slice(thinkingAt, reportAt).includes("det.open = true"), "thinking branch opens its details by default (block appears expanded at step commit)");
	const reportEnd = js.indexOf("} else {", reportAt);
	assert.ok(reportEnd > reportAt && js.slice(reportAt, reportEnd).includes("det.open = boxesExpandedByDefault(showFilterMode)"), "OPEN-1 flip (owner 2026-12-24): background report branch now opens its details by default in Everything (was never-open while only thinking expanded)");
	assert.ok(js.includes('role.textContent = it.phase === "interim" ? "Note" : "Answer";'), "interim reads Note, final reads Answer");
});
