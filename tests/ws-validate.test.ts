// Arch F PR3-1: validateClientMessage (src/ws/validate.ts) mirrors handler strictness
// exactly — frames the handlers refuse with an error reply get that identical string
// back; frames handlers coerce or answer in their own shape pass untouched.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClientMessage } from "../shared/protocol.ts";
import { validateClientMessage } from "../src/ws/validate.ts";

const check = (frame: unknown): string | null => validateClientMessage(frame as ClientMessage);

test("ws-validate queued-delete: id must be a positive integer (handler-identical refusal)", () => {
	assert.equal(check({ type: "chat.queued-delete", id: 3 }), null, "valid id passes");
	for (const id of [0, -2, 1.5, "3", null, undefined]) {
		assert.equal(check({ type: "chat.queued-delete", id }), "That queued message cannot be deleted.", `id ${String(id)} refused`);
	}
	assert.equal(check({ type: "chat.queued-delete" }), "That queued message cannot be deleted.", "missing id refused");
});

test("ws-validate queued-steer-now: id must be a positive integer (handler-identical refusal)", () => {
	assert.equal(check({ type: "chat.queued-steer-now", id: 2 }), null, "valid id passes");
	assert.equal(check({ type: "chat.queued-steer-now", id: 0 }), "That queued message cannot be steered now.", "zero id refused");
	assert.equal(check({ type: "chat.queued-steer-now", id: "2" }), "That queued message cannot be steered now.", "string id refused");
});

test("ws-validate settings: contextLimit and maxTurns must be numbers", () => {
	assert.equal(check({ type: "settings.set", modelId: "m", contextLimit: 1_000_000, maxTurns: 10 }), null, "numbers pass");
	assert.equal(check({ type: "settings.set", modelId: "m", contextLimit: "1e6", maxTurns: 10 }), "Settings must be numbers.", "string contextLimit refused");
	assert.equal(check({ type: "settings.set", modelId: "m", contextLimit: 1_000_000 }), "Settings must be numbers.", "missing maxTurns refused");
	assert.equal(check({ type: "settings.set", modelId: "m", contextLimit: NaN, maxTurns: 1 }), null, "NaN is typeof number, exactly as the handler sees it");
});

test("ws-validate switches: billioncontext and delegates require a boolean on", () => {
	assert.equal(check({ type: "settings.billion-context", on: true }), null, "boolean on passes");
	assert.equal(check({ type: "settings.billion-context", on: "true" }), "Billion-context switch needs on: true or false.", "string on refused");
	assert.equal(check({ type: "settings.billion-context" }), "Billion-context switch needs on: true or false.", "missing on (and no protection fields) refused");
	assert.equal(check({ type: "settings.billion-context", protectedTools: ["bash"] }), null, "protection-only frame passes (P1b writer)");
	assert.equal(check({ type: "settings.billion-context", on: true, compressKeepRecent: 5, turnAligned: true }), null, "on + protection passes");
	assert.equal(check({ type: "settings.billion-context", protectedTools: "bash" }), "protectedTools must be an array of tool names.", "string protectedTools refused");
	assert.equal(check({ type: "settings.billion-context", compressKeepRecent: "3" }), "compressKeepRecent must be a number.", "string compressKeepRecent refused");
	assert.equal(check({ type: "settings.delegates", on: false }), null, "boolean off passes");
	assert.equal(check({ type: "settings.delegates", on: 1 }), "Delegates switch needs on: true or false.", "numeric on refused");
});

test("ws-validate thinking: unknown levels refused, inherit forms pass", () => {
	assert.equal(check({ type: "settings.thinking" }), null, "absent level inherits");
	assert.equal(check({ type: "settings.thinking", level: null }), null, "null inherits");
	assert.equal(check({ type: "settings.thinking", level: "" }), null, "empty inherits");
	assert.equal(check({ type: "settings.thinking", level: "off" }), null, "a real level passes");
	assert.equal(check({ type: "settings.thinking", level: "bogus" }), "Unknown thinking level.", "bogus level refused");
	assert.equal(check({ type: "settings.thinking", level: 42 }), "Unknown thinking level.", "non-string level refused");
});

test("ws-validate schedule-add: content must be non-blank text", () => {
	const timing = { kind: "every", everySeconds: 60 };
	assert.equal(check({ type: "schedule.add", content: 42, timing }), "Schedule prompt must not be empty.", "non-string content refused");
	assert.equal(check({ type: "schedule.add", content: "   ", timing }), "Schedule prompt must not be empty.", "blank content refused");
	assert.equal(check({ type: "schedule.add", content: "ping", timing }), null, "real content passes");
});

test("ws-validate schedule-add: timing mirrors checkTiming exactly", () => {
	const base = { type: "schedule.add", content: "ping" };
	assert.equal(check(base), "Schedule timing is missing.", "missing timing refused with the handler string");
	assert.equal(check({ ...base, timing: { kind: "every", everySeconds: 30 } }), "Interval must be a whole number of seconds, at least 60.", "too-fast interval refused");
	assert.equal(check({ ...base, timing: { kind: "every", everySeconds: 60 } }), null, "minimum interval passes");
	assert.equal(check({ ...base, timing: { kind: "daily", time: "25:00", timeZone: "UTC" } }), "Time must be HH:mm (00:00-23:59).", "bad time refused");
	assert.equal(check({ ...base, timing: { kind: "daily", time: "09:00", timeZone: "UTC" } }), null, "valid daily passes");
	assert.equal(check({ ...base, timing: { kind: "weekly", time: "09:00", timeZone: "UTC", weekdays: [1, 1] } }), "Weekdays must not repeat.", "repeated weekdays refused");
	assert.equal(check({ ...base, timing: { kind: "hourly" } }), "Time must be HH:mm (00:00-23:59).", "unknown kind falls through checkTiming like the handler");
});

test("ws-validate voice: stt audio must be non-empty text, tts text must be a string", () => {
	assert.equal(check({ type: "voice.stt", audio: 42 }), "No recording was sent.", "non-string audio refused");
	assert.equal(check({ type: "voice.stt", audio: "" }), "No recording was sent.", "empty audio refused");
	assert.equal(check({ type: "voice.stt", audio: "QUJD" }), null, "base64 text passes");
	assert.equal(check({ type: "voice.tts", text: 42 }), "Nothing to read.", "non-string text refused");
	assert.equal(check({ type: "voice.tts", text: "" }), null, "empty string is a string, as the handler sees it");
	assert.equal(check({ type: "voice.tts", text: "hi" }), null, "real text passes");
});

test("ws-validate workspace-agents-save: text must be a string", () => {
	assert.equal(check({ type: "workspace.agents-save", folder: "f", text: 42 }), "AGENTS.md must be text.", "non-string text refused");
	assert.equal(check({ type: "workspace.agents-save", folder: "f" }), "AGENTS.md must be text.", "missing text refused");
	assert.equal(check({ type: "workspace.agents-save", folder: "f", text: "# hi" }), null, "real text passes");
});

test("ws-validate mcp-add/mcp-update/mcp-test: config must be a plain object", () => {
	for (const config of [[], null, "x", 5]) {
		assert.equal(check({ type: "mcp.add", name: "s", config }), "config must be an object", `mcp-add config ${JSON.stringify(config)} refused`);
		assert.equal(check({ type: "mcp.update", name: "s", config }), "config must be an object", `mcp-update config ${JSON.stringify(config)} refused`);
		assert.equal(check({ type: "mcp.test", name: "s", config }), "config must be an object", `mcp-test config ${JSON.stringify(config)} refused`);
	}
	assert.equal(check({ type: "mcp.add", name: "s", config: {} }), null, "object config passes");
	assert.equal(check({ type: "mcp.test", name: "s", config: {} }), null, "object config passes for mcp.test (PLAN MK2)");
});

test("ws-validate coercions: shapes handlers coerce or answer themselves all pass", () => {
	assert.equal(check({ type: "settings.review", on: "yes", reviewerModel: 42 }), null, "review coerces on and String()s the model");
	assert.equal(check({ type: "settings.keep-going", on: 1, maxContinues: "x" }), null, "keepgoing coerces on and clamps maxContinues");
	assert.equal(check({ type: "settings.chat-model", modelId: 42 }), null, "chatmodel treats non-string modelId as clear");
	assert.equal(check({ type: "push.allow-set", on: "x" }), null, "push-allow-set reads on === true");
	assert.equal(check({ type: "portal.scan", host: 42, port: "22" }), null, "portal-scan String()/Number() coercions");
	assert.equal(check({ type: "folder.order", folders: "a" }), null, "folder-order Array.isArray coercion");
	assert.equal(check({ type: "secrets.grant", name: "n", folder: "f", on: "x" }), null, "secret-grant reads on === true");
	assert.equal(check({ type: "delegate.cancel", conversationId: "x" }), null, "delegate-cancel answers in its own result shape");
	assert.equal(check({ type: "question.answer", taskId: "x", key: 1, text: 42 }), null, "answer replies via checkAnswer/find-match");
	assert.equal(check({ type: "auth.set", key: 42 }), null, "auth-set coerces key then format-checks");
	assert.equal(check({ type: "secrets.list" }), null, "unvalidated types pass");
	assert.equal(check({ type: "chat.submit", content: "hi", bogus: 1 }), null, "unknown extra fields ignored");
});
