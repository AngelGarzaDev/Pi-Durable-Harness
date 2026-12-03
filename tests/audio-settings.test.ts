// The voice server address as a GUI setting: validation, and save/load through settings.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAudioUrl, loadAudioUrl, saveAudioUrl } from "../src/audio-settings.ts";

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

test("saved address is read back; never saved means undefined (env default applies)", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-settings-"));
	assert.equal(loadAudioUrl(dir), undefined);
	saveAudioUrl(dir, "http://10.0.0.5:8085");
	assert.equal(loadAudioUrl(dir), "http://10.0.0.5:8085");
	saveAudioUrl(dir, "");
	assert.equal(loadAudioUrl(dir), "", "an empty saved value is kept, so it turns voice off even when AUDIO_URL is set");
});

test("saving keeps the other settings.json keys", async () => {
	const { readSettingsFile, writeSettingsFile } = await import("../src/settings.ts");
	const dir = mkdtempSync(join(tmpdir(), "pdw-audio-keep-"));
	writeSettingsFile(dir, { gitRemoteUrl: "https://github.com/o/r.git" });
	saveAudioUrl(dir, "http://10.0.0.6:8085");
	const s = readSettingsFile(dir);
	assert.equal(s.gitRemoteUrl, "https://github.com/o/r.git");
	assert.equal(s.audioUrl, "http://10.0.0.6:8085");
});
