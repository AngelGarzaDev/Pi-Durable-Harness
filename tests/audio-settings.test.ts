// The voice server addresses as GUI settings: validation, save/load through settings.json, and the
// per-service precedence chain (saved per-service > per-service env > saved legacy > legacy env).
// The TTS emotion tag (saved ttsEmotion > AUDIO_TTS_EMOTION > off) follows the same pattern.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAudioUrl, checkTtsEmotion, checkTtsModel, DEFAULT_TTS_MODEL, isTtsEmotionTag, loadSavedAudioUrls, resolveAudioUrls, saveAudioUrls, TTS_EMOTION_TAGS, type AudioUrlEnv, type SavedAudioUrls } from "../src/integrations/audio-settings.ts";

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

test("TTS_EMOTION_TAGS is the bare-name allowlist (no brackets)", () => {
	assert.deepEqual([...TTS_EMOTION_TAGS], [
		"advertisement", "angry", "chuckle", "clear throat", "cough", "crying", "dramatic", "fear", "gasp",
		"groan", "happy", "laugh", "narration", "sarcastic", "shush", "sigh", "sniff", "surprised", "whispering",
	]);
	assert.ok(TTS_EMOTION_TAGS.every((tag) => isTtsEmotionTag(tag)));
	assert.equal(isTtsEmotionTag("[happy]"), false);
	assert.equal(isTtsEmotionTag(""), false);
	assert.equal(isTtsEmotionTag(42), false);
});

test("empty emotion is allowed and means no tag; every allowlisted tag is accepted (trimmed)", () => {
	assert.deepEqual(checkTtsEmotion(""), { ok: true, emotion: "" });
	assert.deepEqual(checkTtsEmotion("   "), { ok: true, emotion: "" });
	for (const tag of TTS_EMOTION_TAGS) assert.deepEqual(checkTtsEmotion(tag), { ok: true, emotion: tag });
	assert.deepEqual(checkTtsEmotion("  happy  "), { ok: true, emotion: "happy" });
});

test("non-allowlisted, bracketed, mis-cased and non-text emotions are refused", () => {
	for (const bad of ["bogus", "[happy]", "Happy", "HAPPY", "clear  throat", "happy!", 42, null]) {
		const r = checkTtsEmotion(bad);
		assert.equal(r.ok, false, `should refuse ${JSON.stringify(bad)}`);
		if (!r.ok) assert.match(r.error, /voice style/);
	}
});

const noEnv: AudioUrlEnv = { ttsUrl: "", sttUrl: "", legacyUrl: "", ttsEmotion: "" };

// Every tier of the precedence chain, for each service independently.
test("resolver: saved per-service wins over env per-service, saved legacy and env legacy", () => {
	const saved: SavedAudioUrls = { tts: "saved-tts", stt: "saved-stt", legacy: "saved-legacy" };
	const env: AudioUrlEnv = { ttsUrl: "env-tts", sttUrl: "env-stt", legacyUrl: "env-legacy", ttsEmotion: "" };
	assert.deepEqual(resolveAudioUrls(saved, env), { ttsUrl: "saved-tts", sttUrl: "saved-stt", ttsEmotion: "", ttsModel: "chatterbox-turbo" });
});

test("resolver: a saved empty per-service value is off and wins over everything else", () => {
	const saved: SavedAudioUrls = { tts: "", stt: "", legacy: "saved-legacy" };
	const env: AudioUrlEnv = { ttsUrl: "env-tts", sttUrl: "env-stt", legacyUrl: "env-legacy", ttsEmotion: "" };
	assert.deepEqual(resolveAudioUrls(saved, env), { ttsUrl: "", sttUrl: "", ttsEmotion: "", ttsModel: "chatterbox-turbo" });
});

test("resolver: non-empty per-service env wins over saved legacy and env legacy", () => {
	const saved: SavedAudioUrls = { legacy: "saved-legacy" };
	const env: AudioUrlEnv = { ttsUrl: "env-tts", sttUrl: "env-stt", legacyUrl: "env-legacy", ttsEmotion: "" };
	assert.deepEqual(resolveAudioUrls(saved, env), { ttsUrl: "env-tts", sttUrl: "env-stt", ttsEmotion: "", ttsModel: "chatterbox-turbo" });
});

test("resolver: empty per-service env counts as unset and falls through to saved legacy", () => {
	const saved: SavedAudioUrls = { legacy: "saved-legacy" };
	assert.deepEqual(resolveAudioUrls(saved, { ttsUrl: "", sttUrl: "", legacyUrl: "env-legacy", ttsEmotion: "" }), { ttsUrl: "saved-legacy", sttUrl: "saved-legacy", ttsEmotion: "", ttsModel: "chatterbox-turbo" });
});

test("resolver: a saved empty legacy value wins over env legacy (the old single-address behaviour)", () => {
	const saved: SavedAudioUrls = { legacy: "" };
	assert.deepEqual(resolveAudioUrls(saved, { ttsUrl: "", sttUrl: "", legacyUrl: "env-legacy", ttsEmotion: "" }), { ttsUrl: "", sttUrl: "", ttsEmotion: "", ttsModel: "chatterbox-turbo" });
});

test("resolver: env legacy is the last default, for both services", () => {
	assert.deepEqual(resolveAudioUrls({}, { ttsUrl: "", sttUrl: "", legacyUrl: "env-legacy", ttsEmotion: "" }), { ttsUrl: "env-legacy", sttUrl: "env-legacy", ttsEmotion: "", ttsModel: "chatterbox-turbo" });
});

test("resolver: nothing saved and nothing set means both off", () => {
	assert.deepEqual(resolveAudioUrls({}, noEnv), { ttsUrl: "", sttUrl: "", ttsEmotion: "", ttsModel: "chatterbox-turbo" });
});

test("resolver: services resolve independently (saved tts, env stt; empty env tts falls to legacy)", () => {
	assert.deepEqual(
		resolveAudioUrls({ tts: "saved-tts" }, { ttsUrl: "env-tts", sttUrl: "env-stt", legacyUrl: "env-legacy", ttsEmotion: "" }),
		{ ttsUrl: "saved-tts", sttUrl: "env-stt", ttsEmotion: "", ttsModel: "chatterbox-turbo" },
	);
	assert.deepEqual(
		resolveAudioUrls({}, { ttsUrl: "", sttUrl: "env-stt", legacyUrl: "env-legacy", ttsEmotion: "" }),
		{ ttsUrl: "env-legacy", sttUrl: "env-stt", ttsEmotion: "", ttsModel: "chatterbox-turbo" },
	);
	assert.deepEqual(
		resolveAudioUrls({ stt: "" }, { ttsUrl: "env-tts", sttUrl: "env-stt", legacyUrl: "env-legacy", ttsEmotion: "" }),
		{ ttsUrl: "env-tts", sttUrl: "", ttsEmotion: "", ttsModel: "chatterbox-turbo" },
	);
});

test("resolver: emotion precedence is saved (including empty = off) > env > off", () => {
	const env = (ttsEmotion: string): AudioUrlEnv => ({ ttsUrl: "", sttUrl: "", legacyUrl: "", ttsEmotion });
	assert.equal(resolveAudioUrls({ ttsEmotion: "happy" }, env("angry")).ttsEmotion, "happy", "saved wins over env");
	assert.equal(resolveAudioUrls({ ttsEmotion: "" }, env("angry")).ttsEmotion, "", "a saved empty value is off and wins over env");
	assert.equal(resolveAudioUrls({}, env("angry")).ttsEmotion, "angry", "env applies when nothing is saved");
	assert.equal(resolveAudioUrls({}, env("")).ttsEmotion, "", "nothing saved and no env means off");
	assert.equal(resolveAudioUrls({}, env("  sigh ")).ttsEmotion, "sigh", "the env value is trimmed");
});

test("resolver: a non-allowlisted emotion candidate resolves to off, never through to the speech text", () => {
	const env = (ttsEmotion: string): AudioUrlEnv => ({ ttsUrl: "", sttUrl: "", legacyUrl: "", ttsEmotion });
	assert.equal(resolveAudioUrls({}, env("bogus")).ttsEmotion, "");
	assert.equal(resolveAudioUrls({ ttsEmotion: "[happy]" }, env("happy")).ttsEmotion, "", "a hand-edited bad saved value is off, not the env tag");
});

test("saved addresses are read back; never saved means undefined (env defaults apply)", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-settings-"));
	assert.deepEqual(loadSavedAudioUrls(dir), { tts: undefined, stt: undefined, legacy: undefined, ttsEmotion: undefined, ttsModel: undefined });
	saveAudioUrls(dir, "http://10.0.0.5:8085", "http://10.0.0.6:8086");
	assert.deepEqual(loadSavedAudioUrls(dir), { tts: "http://10.0.0.5:8085", stt: "http://10.0.0.6:8086", legacy: undefined, ttsEmotion: undefined, ttsModel: undefined });
	saveAudioUrls(dir, "", "http://10.0.0.6:8086");
	assert.equal(loadSavedAudioUrls(dir).tts, "", "an empty saved value is kept, so it turns that service off even when its env var is set");
});

test("legacy audioUrl is read until the per-service keys are saved; non-string values count as never saved", async () => {
	const { writeSettingsFile } = await import("../src/chats/settings.ts");
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-legacy-"));
	writeSettingsFile(dir, { audioUrl: "http://10.0.0.7:8085" });
	assert.deepEqual(loadSavedAudioUrls(dir), { tts: undefined, stt: undefined, legacy: "http://10.0.0.7:8085", ttsEmotion: undefined, ttsModel: undefined });
	writeSettingsFile(dir, { ttsUrl: 42, sttUrl: "", audioUrl: null, ttsEmotion: 42 });
	assert.deepEqual(loadSavedAudioUrls(dir), { tts: undefined, stt: "", legacy: undefined, ttsEmotion: undefined, ttsModel: undefined });
});

test("saving writes both keys, deletes the legacy key, and keeps the other settings.json keys", async () => {
	const { readSettingsFile, writeSettingsFile } = await import("../src/chats/settings.ts");
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-keep-"));
	writeSettingsFile(dir, { gitRemoteUrl: "https://github.com/o/r.git", audioUrl: "http://10.0.0.9:8085" });
	saveAudioUrls(dir, "http://10.0.0.6:8085", "http://10.0.0.6:8086");
	const s = readSettingsFile(dir);
	assert.equal(s.gitRemoteUrl, "https://github.com/o/r.git");
	assert.equal(s.ttsUrl, "http://10.0.0.6:8085");
	assert.equal(s.sttUrl, "http://10.0.0.6:8086");
	assert.equal("audioUrl" in s, false, "the legacy key is deleted once per-service keys exist");
	assert.equal("ttsEmotion" in s, false, "a URL-only save on a file with no saved emotion does not invent one");
});

test("the saved emotion round-trips and neither save half wipes the other", async () => {
	const { readSettingsFile, writeSettingsFile } = await import("../src/chats/settings.ts");
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-emotion-"));
	writeSettingsFile(dir, { gitRemoteUrl: "https://github.com/o/r.git" });
	saveAudioUrls(dir, "http://10.0.0.5:8085", "http://10.0.0.6:8086", "happy");
	assert.deepEqual(loadSavedAudioUrls(dir), { tts: "http://10.0.0.5:8085", stt: "http://10.0.0.6:8086", legacy: undefined, ttsEmotion: "happy", ttsModel: undefined });
	assert.equal(readSettingsFile(dir).gitRemoteUrl, "https://github.com/o/r.git", "saving the emotion keeps the other settings.json keys");
	// A URL-only save (no ttsEmotion argument, as an older client sends) must not wipe the saved tag.
	saveAudioUrls(dir, "http://10.0.0.7:8085", "http://10.0.0.8:8086");
	assert.equal(loadSavedAudioUrls(dir).ttsEmotion, "happy");
	assert.equal(loadSavedAudioUrls(dir).tts, "http://10.0.0.7:8085");
	// Saving the emotion (here: off) must not wipe the saved addresses.
	saveAudioUrls(dir, "http://10.0.0.7:8085", "http://10.0.0.8:8086", "");
	assert.equal(loadSavedAudioUrls(dir).ttsEmotion, "", "an empty saved emotion is kept, so it turns the tag off even when env sets one");
	assert.equal(loadSavedAudioUrls(dir).tts, "http://10.0.0.7:8085");
	assert.equal(loadSavedAudioUrls(dir).stt, "http://10.0.0.8:8086");
});

test("resolver: the TTS model precedence is saved > env > the turbo default, invalid values fall through", () => {
	const env = (ttsModel?: string): AudioUrlEnv => ({ ttsUrl: "", sttUrl: "", legacyUrl: "", ttsEmotion: "", ttsModel });
	assert.equal(resolveAudioUrls({ ttsModel: "chatterbox" }, env("other-model")).ttsModel, "chatterbox", "saved wins over env");
	assert.equal(resolveAudioUrls({ ttsModel: "bad model!" }, env("other-model")).ttsModel, "other-model", "an invalid saved value falls through to env");
	assert.equal(resolveAudioUrls({}, env("bad model!")).ttsModel, DEFAULT_TTS_MODEL, "an invalid env value falls through to the default");
	assert.equal(resolveAudioUrls({}, env()).ttsModel, DEFAULT_TTS_MODEL);
	assert.equal(resolveAudioUrls({}, env("  chatterbox  ")).ttsModel, "chatterbox", "the env value is trimmed");
});

test("checkTtsModel accepts empty (clear) and pattern-valid names, and refuses anything else", () => {
	assert.deepEqual(checkTtsModel(""), { ok: true, model: "" });
	assert.deepEqual(checkTtsModel("chatterbox"), { ok: true, model: "chatterbox" });
	assert.deepEqual(checkTtsModel("  chatterbox-turbo  "), { ok: true, model: "chatterbox-turbo" });
	for (const bad of ["bad model!", "x".repeat(65), 42, null]) assert.equal(checkTtsModel(bad).ok, false, String(bad));
});

test("the saved TTS model round-trips; clearing it removes the override and a URL-only save keeps it", async () => {
	const { readSettingsFile } = await import("../src/chats/settings.ts");
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-model-"));
	saveAudioUrls(dir, "http://10.0.0.5:8085", "http://10.0.0.6:8086", undefined, "chatterbox");
	assert.equal(loadSavedAudioUrls(dir).ttsModel, "chatterbox");
	saveAudioUrls(dir, "http://10.0.0.7:8085", "http://10.0.0.8:8086");
	assert.equal(loadSavedAudioUrls(dir).ttsModel, "chatterbox", "a save without a model keeps the saved one");
	saveAudioUrls(dir, "http://10.0.0.7:8085", "http://10.0.0.8:8086", undefined, "");
	assert.equal(loadSavedAudioUrls(dir).ttsModel, undefined, "an empty model clears the override");
	assert.equal("ttsModel" in readSettingsFile(dir), false);
});
