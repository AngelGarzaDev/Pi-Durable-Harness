// The uploaded voice sample for TTS cloning. It lives only in the app container's DATA_DIR (never in a
// runner workspace, which the runner agent can read), stored mode 0600 beside settings.json. The settings
// file holds only metadata (never the bytes); the browser is told the metadata plus whether a sample is
// enrolled with the TTS server, mirroring how provider keys expose hasKey but never the key itself.

import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readSettingsFile, writeSettingsFile } from "../chats/settings.js";
import { writeFileAtomic } from "../lib/json-file.js";
import { MAX_AUDIO_BYTES } from "./voice.js";

export const VOICE_SAMPLE_NAME = "default";

export type VoiceSampleExt = "wav" | "mp3" | "ogg" | "m4a";

export interface VoiceSampleMeta {
	fileName: string;
	ext: VoiceSampleExt;
	bytes: number;
	uploadedAt: string;
	enrolled: boolean;
}

const VOICE_SAMPLE_EXTS: readonly VoiceSampleExt[] = ["wav", "mp3", "ogg", "m4a"];

function isVoiceSampleExt(value: unknown): value is VoiceSampleExt {
	return typeof value === "string" && (VOICE_SAMPLE_EXTS as readonly string[]).includes(value);
}

export function voiceSampleExtForFileName(fileName: string): VoiceSampleExt | null {
	const lower = fileName.toLowerCase();
	for (const ext of VOICE_SAMPLE_EXTS) if (lower.endsWith(`.${ext}`)) return ext;
	return null;
}

export function voiceSampleMime(ext: VoiceSampleExt): string {
	switch (ext) {
		case "wav": return "audio/wav";
		case "mp3": return "audio/mpeg";
		case "ogg": return "audio/ogg";
		case "m4a": return "audio/mp4";
	}
}

function asciiAt(bytes: Uint8Array, from: number, to: number): string {
	let s = "";
	for (let i = from; i < to; i++) s += String.fromCharCode(bytes[i]);
	return s;
}

// Magic-byte check per extension, so a renamed text file cannot enrol as a voice sample.
export function hasVoiceSampleMagic(bytes: Uint8Array, ext: VoiceSampleExt): boolean {
	switch (ext) {
		case "wav": return bytes.length >= 12 && asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 12) === "WAVE";
		case "mp3": return (bytes.length >= 3 && asciiAt(bytes, 0, 3) === "ID3") || (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0);
		case "ogg": return bytes.length >= 4 && asciiAt(bytes, 0, 4) === "OggS";
		case "m4a": return bytes.length >= 8 && asciiAt(bytes, 4, 8) === "ftyp";
	}
}

export function validateVoiceSample(bytes: Uint8Array, fileName: string): { ok: true; ext: VoiceSampleExt } | { ok: false; error: string; status: number } {
	if (bytes.length === 0) return { ok: false, error: "The voice sample is empty.", status: 400 };
	if (bytes.length > MAX_AUDIO_BYTES) return { ok: false, error: "The voice sample is too large (10 MB maximum).", status: 413 };
	const ext = voiceSampleExtForFileName(fileName);
	if (ext === null) return { ok: false, error: "The voice sample must be a .wav, .mp3, .ogg or .m4a file.", status: 400 };
	if (!hasVoiceSampleMagic(bytes, ext)) return { ok: false, error: "That file does not look like a " + ext + " audio file.", status: 400 };
	return { ok: true, ext };
}

export function voiceSamplePath(dataDir: string, ext: VoiceSampleExt): string {
	return join(dataDir, `voice-sample.${ext}`);
}

// Display names only: an uploaded name is reduced to its final path component, stripped of control
// characters and capped, so separators or overlong strings never survive into stored metadata.
export function cleanVoiceSampleFileName(fileName: string, ext?: VoiceSampleExt): string {
	const base = String(fileName).split("/").pop()?.split("\\").pop() ?? "";
	const cleaned = base.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 128);
	return cleaned === "" ? `sample.${ext ?? "wav"}` : cleaned;
}

// Metadata from settings.json, but only while the sample file itself is still there: a hand-deleted
// file reads as no sample rather than as an enrolment that would fail later.
export function loadVoiceSampleMeta(dataDir: string): VoiceSampleMeta | null {
	const raw = readSettingsFile(dataDir).ttsVoiceSample;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const meta = raw as Record<string, unknown>;
	if (!isVoiceSampleExt(meta.ext)) return null;
	if (typeof meta.fileName !== "string" || meta.fileName.trim() === "") return null;
	if (cleanVoiceSampleFileName(meta.fileName) !== meta.fileName) return null;
	if (typeof meta.bytes !== "number" || !Number.isInteger(meta.bytes) || meta.bytes <= 0 || meta.bytes > MAX_AUDIO_BYTES) return null;
	if (typeof meta.uploadedAt !== "string" || meta.uploadedAt === "") return null;
	if (!existsSync(voiceSamplePath(dataDir, meta.ext))) return null;
	return { fileName: meta.fileName, ext: meta.ext, bytes: meta.bytes, uploadedAt: meta.uploadedAt, enrolled: meta.enrolled === true };
}

export function readVoiceSample(dataDir: string): { meta: VoiceSampleMeta; bytes: Buffer } | null {
	const meta = loadVoiceSampleMeta(dataDir);
	if (meta === null) return null;
	let bytes: Buffer;
	try { bytes = readFileSync(voiceSamplePath(dataDir, meta.ext)); } catch { return null; }
	if (bytes.length === 0 || bytes.length > MAX_AUDIO_BYTES || !hasVoiceSampleMagic(bytes, meta.ext)) return null;
	return { meta, bytes };
}

// Replacing the sample also removes any previous file under a different extension, so exactly one
// voice-sample.* file exists. A fresh upload is never enrolled until the TTS server accepts it.
export function saveVoiceSample(dataDir: string, bytes: Uint8Array, fileName: string, ext: VoiceSampleExt): VoiceSampleMeta {
	mkdirSync(dataDir, { recursive: true });
	for (const other of VOICE_SAMPLE_EXTS) if (other !== ext) rmSync(voiceSamplePath(dataDir, other), { force: true });
	writeFileAtomic(voiceSamplePath(dataDir, ext), bytes, { mode: 0o600 });
	const meta: VoiceSampleMeta = { fileName: cleanVoiceSampleFileName(fileName, ext), ext, bytes: bytes.length, uploadedAt: new Date().toISOString(), enrolled: false };
	writeSettingsFile(dataDir, { ...readSettingsFile(dataDir), ttsVoiceSample: meta });
	return meta;
}

export type VoiceSampleIdentity = Pick<VoiceSampleMeta, "fileName" | "ext" | "bytes" | "uploadedAt">;

// Compare-and-set enrolment: an enrolment awaited for one upload must never flip the flag on a newer
// upload (or a deleted one) that replaced it while the TTS server was answering slowly.
export function setVoiceSampleEnrolled(dataDir: string, enrolled: boolean, expected?: VoiceSampleIdentity): VoiceSampleMeta | null {
	const meta = loadVoiceSampleMeta(dataDir);
	if (meta === null) return null;
	if (expected && (meta.fileName !== expected.fileName || meta.ext !== expected.ext || meta.bytes !== expected.bytes || meta.uploadedAt !== expected.uploadedAt)) return meta;
	const next: VoiceSampleMeta = { ...meta, enrolled };
	writeSettingsFile(dataDir, { ...readSettingsFile(dataDir), ttsVoiceSample: next });
	return next;
}

export function deleteVoiceSample(dataDir: string): VoiceSampleMeta | null {
	const previous = loadVoiceSampleMeta(dataDir);
	for (const ext of VOICE_SAMPLE_EXTS) rmSync(voiceSamplePath(dataDir, ext), { force: true });
	const settings = { ...readSettingsFile(dataDir) };
	delete settings.ttsVoiceSample;
	writeSettingsFile(dataDir, settings);
	return previous;
}
