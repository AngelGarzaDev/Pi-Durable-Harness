// The voice server addresses as GUI settings: validation, save/load through settings.json, and the
// per-service precedence chain (saved per-service > per-service env > saved legacy > legacy env).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAudioUrl, loadSavedAudioUrls, resolveAudioUrls, saveAudioUrls, type AudioUrlEnv, type SavedAudioUrls } from "../src/audio-settings.ts";

test("empty address is allowed and means voice off", () => {
	assert.deepEqual(checkAudioUrl(""), { ok: true, url: "" });
	assert.deepEqual(checkAudioUrl("   "), { ok: true, url: "" });
});

test("http and https addresses are accepted; trailing slashes removed", () => {
	assert.deepEqual(checkAudioUrl("http://192.168.1.10:8085"), { ok: true, url: "http://192.168.1.10:8085" });
	assert.deepEqual(checkAudioUrl("https://audio.example.net/"), { ok: true, url: "https://audio.example.net" });
});

test("non-text, bad schemes, credentials, queries and spaces are refused", () => {
	for (const bad of [42, "ftp://x:21", "not a url", "http://a b", "http://user:pw@host:8085", "http://host:8085?x=1", "http://host:8085#f",]) {
		const r = checkAudioUrl(bad);
		assert.equal(r.ok, false, `should refuse ${JSON.stringify(bad)}`);
	}
});

const noEnv: AudioUrlEnv = { ttsUrl: "", sttUrl: "", legacyUrl: "" };

// Every tier of the precedence chain, for each service independently.
test("resolver: saved per-service wins over env per-service, saved legacy and env legacy", () => {
	const saved: SavedAudioUrls = { tts: "saved-tts", stt: "saved-stt", legacy: "saved-legacy" };
	const env: AudioUrlEnv = { ttsUrl: "env-tts", sttUrl: "env-stt", legacyUrl: "env-legacy" };
	assert.deepEqual(resolveAudioUrls(saved, env), { ttsUrl: "saved-tts", sttUrl: "saved-stt" });
});

test("resolver: a saved empty per-service value is off and wins over everything else", () => {
	const saved: SavedAudioUrls = { tts: "", stt: "", legacy: "saved-legacy" };
	const env: AudioUrlEnv = { ttsUrl: "env-tts", sttUrl: "env-stt", legacyUrl: "env-legacy" };
	assert.deepEqual(resolveAudioUrls(saved, env), { ttsUrl: "", sttUrl: "" });
});

test("resolver: non-empty per-service env wins over saved legacy and env legacy", () => {
	const saved: SavedAudioUrls = { legacy: "saved-legacy" };
	const env: AudioUrlEnv = { ttsUrl: "env-tts", sttUrl: "env-stt", legacyUrl: "env-legacy" };
	assert.deepEqual(resolveAudioUrls(saved, env), { ttsUrl: "env-tts", sttUrl: "env-stt" });
});

test("resolver: empty per-service env counts as unset and falls through to saved legacy", () => {
	const saved: SavedAudioUrls = { legacy: "saved-legacy" };
	assert.deepEqual(resolveAudioUrls(saved, { ttsUrl: "", sttUrl: "", legacyUrl: "env-legacy" }), { ttsUrl: "saved-legacy", sttUrl: "saved-legacy" });
});

test("resolver: a saved empty legacy value wins over env legacy (the old single-address behaviour)", () => {
	const saved: SavedAudioUrls = { legacy: "" };
	assert.deepEqual(resolveAudioUrls(saved, { ttsUrl: "", sttUrl: "", legacyUrl: "env-legacy" }), { ttsUrl: "", sttUrl: "" });
});

test("resolver: env legacy is the last default, for both services", () => {
	assert.deepEqual(resolveAudioUrls({}, { ttsUrl: "", sttUrl: "", legacyUrl: "env-legacy" }), { ttsUrl: "env-legacy", sttUrl: "env-legacy" });
});

test("resolver: nothing saved and nothing set means both off", () => {
	assert.deepEqual(resolveAudioUrls({}, noEnv), { ttsUrl: "", sttUrl: "" });
});

test("resolver: services resolve independently (saved tts, env stt; empty env tts falls to legacy)", () => {
	assert.deepEqual(
		resolveAudioUrls({ tts: "saved-tts" }, { ttsUrl: "env-tts", sttUrl: "env-stt", legacyUrl: "env-legacy" }),
		{ ttsUrl: "saved-tts", sttUrl: "env-stt" },
	);
	assert.deepEqual(
		resolveAudioUrls({}, { ttsUrl: "", sttUrl: "env-stt", legacyUrl: "env-legacy" }),
		{ ttsUrl: "env-legacy", sttUrl: "env-stt" },
	);
	assert.deepEqual(
		resolveAudioUrls({ stt: "" }, { ttsUrl: "env-tts", sttUrl: "env-stt", legacyUrl: "env-legacy" }),
		{ ttsUrl: "env-tts", sttUrl: "" },
	);
});

test("saved addresses are read back; never saved means undefined (env defaults apply)", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-settings-"));
	assert.deepEqual(loadSavedAudioUrls(dir), { tts: undefined, stt: undefined, legacy: undefined });
	saveAudioUrls(dir, "http://10.0.0.5:8085", "http://10.0.0.6:8086");
	assert.deepEqual(loadSavedAudioUrls(dir), { tts: "http://10.0.0.5:8085", stt: "http://10.0.0.6:8086", legacy: undefined });
	saveAudioUrls(dir, "", "http://10.0.0.6:8086");
	assert.equal(loadSavedAudioUrls(dir).tts, "", "an empty saved value is kept, so it turns that service off even when its env var is set");
});

test("legacy audioUrl is read until the per-service keys are saved; non-string values count as never saved", async () => {
	const { writeSettingsFile } = await import("../src/settings.ts");
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-legacy-"));
	writeSettingsFile(dir, { audioUrl: "http://10.0.0.7:8085" });
	assert.deepEqual(loadSavedAudioUrls(dir), { tts: undefined, stt: undefined, legacy: "http://10.0.0.7:8085" });
	writeSettingsFile(dir, { ttsUrl: 42, sttUrl: "", audioUrl: null });
	assert.deepEqual(loadSavedAudioUrls(dir), { tts: undefined, stt: "", legacy: undefined });
});

test("saving writes both keys, deletes the legacy key, and keeps the other settings.json keys", async () => {
	const { readSettingsFile, writeSettingsFile } = await import("../src/settings.ts");
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-keep-"));
	writeSettingsFile(dir, { gitRemoteUrl: "https://github.com/o/r.git", audioUrl: "http://10.0.0.9:8085" });
	saveAudioUrls(dir, "http://10.0.0.6:8085", "http://10.0.0.6:8086");
	const s = readSettingsFile(dir);
	assert.equal(s.gitRemoteUrl, "https://github.com/o/r.git");
	assert.equal(s.ttsUrl, "http://10.0.0.6:8085");
	assert.equal(s.sttUrl, "http://10.0.0.6:8086");
	assert.equal("audioUrl" in s, false, "the legacy key is deleted once per-service keys exist");
});
