// Voice-sample store (TTS-VOICE-CLONE): app-side DATA_DIR storage for the chatterbox clone
// reference sample. The runner never sees these bytes; only validated metadata is kept in settings.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	deleteVoiceSample,
	hasVoiceSampleMagic,
	loadVoiceSampleMeta,
	readVoiceSample,
	saveVoiceSample,
	setVoiceSampleEnrolled,
	validateVoiceSample,
	voiceSampleExtForFileName,
	voiceSampleMime,
	voiceSamplePath,
} from "../src/integrations/voice-sample.ts";
import { MAX_AUDIO_BYTES } from "../src/integrations/voice.ts";
import { readSettingsFile, writeSettingsFile } from "../src/chats/settings.ts";

const wavBytes = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt ")]);
const mp3Bytes = Buffer.from("ID3xxxxxxxx");
const oggBytes = Buffer.from("OggSxxxxxxxx");
const m4aBytes = Buffer.concat([Buffer.alloc(4), Buffer.from("ftypisom")]);

function tmpDir(): string {
	return mkdtempSync(join(tmpdir(), "pdw-voice-sample-"));
}

test("voice-sample: file-name extensions map to the supported audio kinds, anything else is refused", () => {
	assert.equal(voiceSampleExtForFileName("CLIP.WAV"), "wav");
	assert.equal(voiceSampleExtForFileName("take.mp3"), "mp3");
	assert.equal(voiceSampleExtForFileName("take.ogg"), "ogg");
	assert.equal(voiceSampleExtForFileName("take.m4a"), "m4a");
	assert.equal(voiceSampleExtForFileName("notes.txt"), null);
	assert.equal(voiceSampleExtForFileName("no-extension"), null);
	assert.equal(voiceSampleMime("wav"), "audio/wav");
	assert.equal(voiceSampleMime("mp3"), "audio/mpeg");
	assert.equal(voiceSampleMime("ogg"), "audio/ogg");
	assert.equal(voiceSampleMime("m4a"), "audio/mp4");
});

test("voice-sample: magic bytes must match the extension", () => {
	assert.equal(hasVoiceSampleMagic(wavBytes, "wav"), true);
	assert.equal(hasVoiceSampleMagic(Buffer.from("RIFFxxxxWVAFxxxx"), "wav"), false);
	assert.equal(hasVoiceSampleMagic(mp3Bytes, "mp3"), true, "ID3 header");
	assert.equal(hasVoiceSampleMagic(Buffer.from([0xff, 0xfb, 0x90, 0x00]), "mp3"), true, "MPEG frame sync");
	assert.equal(hasVoiceSampleMagic(Buffer.from("not audio at all"), "mp3"), false);
	assert.equal(hasVoiceSampleMagic(oggBytes, "ogg"), true);
	assert.equal(hasVoiceSampleMagic(Buffer.from("OggXxxxxxxxx"), "ogg"), false);
	assert.equal(hasVoiceSampleMagic(m4aBytes, "m4a"), true);
	assert.equal(hasVoiceSampleMagic(Buffer.from("xxxxxxxxftyp"), "m4a"), false, "ftyp must sit at offset 4");
});

test("voice-sample: validation refuses empty, oversized, wrong-extension and wrong-magic uploads", () => {
	const empty = validateVoiceSample(new Uint8Array(0), "sample.wav");
	assert.equal(empty.ok, false);
	if (!empty.ok) assert.equal(empty.status, 400);
	const big = validateVoiceSample(new Uint8Array(MAX_AUDIO_BYTES + 1), "sample.wav");
	assert.equal(big.ok, false);
	if (!big.ok) assert.equal(big.status, 413);
	const badExt = validateVoiceSample(wavBytes, "sample.txt");
	assert.equal(badExt.ok, false);
	if (!badExt.ok) assert.equal(badExt.status, 400);
	const badMagic = validateVoiceSample(Buffer.from("hello there world"), "sample.wav");
	assert.equal(badMagic.ok, false);
	if (!badMagic.ok) assert.equal(badMagic.status, 400);
	assert.deepEqual(validateVoiceSample(wavBytes, "sample.wav"), { ok: true, ext: "wav" });
});

test("voice-sample: save/load round-trips as a 0600 app-side file and keeps the other settings keys", () => {
	const dir = tmpDir();
	writeSettingsFile(dir, { other: 1 });
	const meta = saveVoiceSample(dir, wavBytes, "sample.wav", "wav");
	assert.equal(meta.enrolled, false, "a freshly saved sample is not enrolled yet");
	assert.equal(meta.fileName, "sample.wav");
	assert.equal(meta.ext, "wav");
	assert.equal(meta.bytes, wavBytes.length);
	assert.ok(meta.uploadedAt.length > 0);
	assert.deepEqual(loadVoiceSampleMeta(dir), meta);
	assert.equal(statSync(voiceSamplePath(dir, "wav")).mode & 0o777, 0o600, "the sample file is private to the app");
	assert.equal(readSettingsFile(dir).other, 1, "other settings.json keys survive the save");
	const read = readVoiceSample(dir);
	assert.ok(read);
	assert.equal(Buffer.compare(read.bytes, wavBytes), 0);
});

test("voice-sample: replacing the sample removes the old extension file; delete removes file and metadata", () => {
	const dir = tmpDir();
	saveVoiceSample(dir, wavBytes, "sample.wav", "wav");
	saveVoiceSample(dir, mp3Bytes, "sample.mp3", "mp3");
	assert.equal(existsSync(voiceSamplePath(dir, "wav")), false, "the old wav file is removed");
	assert.equal(loadVoiceSampleMeta(dir)?.ext, "mp3");
	const removed = deleteVoiceSample(dir);
	assert.equal(removed?.ext, "mp3", "delete returns the previous metadata");
	assert.equal(existsSync(voiceSamplePath(dir, "mp3")), false);
	assert.equal("ttsVoiceSample" in readSettingsFile(dir), false, "the settings key is deleted");
	assert.equal(loadVoiceSampleMeta(dir), null);
});

test("voice-sample: a stale CAS identity does not flip the enrolled flag on a replaced sample", () => {
	const dir = tmpDir();
	const first = saveVoiceSample(dir, wavBytes, "first.wav", "wav");
	const second = saveVoiceSample(dir, wavBytes, "second.wav", "wav");
	const flipped = setVoiceSampleEnrolled(dir, true, first);
	assert.equal(flipped?.enrolled, false, "the replaced sample stays unenrolled");
	assert.equal(flipped?.fileName, second.fileName, "the current metadata is returned unchanged");
	assert.equal(loadVoiceSampleMeta(dir)?.enrolled, false);
});

test("voice-sample: saved file names are reduced to a clean basename", () => {
	const dir = tmpDir();
	const meta = saveVoiceSample(dir, wavBytes, "..\\..\\evil name.wav", "wav");
	assert.equal(meta.fileName, "evil name.wav");
	assert.equal(meta.fileName.includes("/"), false);
	assert.equal(meta.fileName.includes("\\"), false);
});

test("voice-sample: metadata whose fileName contains separators reads as no sample", () => {
	const dir = tmpDir();
	writeFileSync(join(dir, "voice-sample.wav"), wavBytes);
	writeSettingsFile(dir, { ttsVoiceSample: { fileName: "a/b.wav", ext: "wav", bytes: wavBytes.length, uploadedAt: "2026-01-01T00:00:00.000Z", enrolled: true } });
	assert.equal(loadVoiceSampleMeta(dir), null);
});

test("voice-sample: the enrolled flag flips and persists; missing files and corrupt metadata read as no sample", () => {
	const dir = tmpDir();
	assert.equal(setVoiceSampleEnrolled(dir, true), null, "no sample to mark");
	saveVoiceSample(dir, wavBytes, "sample.wav", "wav");
	assert.equal(setVoiceSampleEnrolled(dir, true)?.enrolled, true);
	assert.equal(loadVoiceSampleMeta(dir)?.enrolled, true);
	assert.equal(setVoiceSampleEnrolled(dir, false)?.enrolled, false);
	rmSync(voiceSamplePath(dir, "wav"));
	assert.equal(loadVoiceSampleMeta(dir), null, "metadata without its file is no sample");
	assert.equal(readVoiceSample(dir), null);
	writeSettingsFile(dir, { ttsVoiceSample: { fileName: "x.exe", ext: "exe", bytes: 10, uploadedAt: "2026-01-01T00:00:00.000Z", enrolled: true } });
	writeFileSync(join(dir, "voice-sample.exe"), "x");
	assert.equal(loadVoiceSampleMeta(dir), null, "an unsupported extension in the metadata is no sample");
});
