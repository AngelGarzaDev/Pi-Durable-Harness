import { readSettingsFile, writeSettingsFile } from "../chats/settings.js";

// The audio.cpp addresses are GUI settings (settings.json keys "ttsUrl"/"sttUrl", with the legacy single
// key "audioUrl" from before the split). The environment (AUDIO_TTS_URL, AUDIO_STT_URL, and the legacy
// AUDIO_URL) only supplies defaults for services that have never been saved. An empty saved value for a
// service turns that service off, even when the environment sets an address for it. The TTS emotion tag
// (settings.json key "ttsEmotion", env AUDIO_TTS_EMOTION) follows the same pattern without a legacy tier:
// a saved value (including "" = off) wins, then the env value, then off.
export interface SavedAudioUrls {
	tts?: string;
	stt?: string;
	legacy?: string;
	ttsEmotion?: string;
}

export interface AudioUrlEnv {
	ttsUrl: string;
	sttUrl: string;
	legacyUrl: string;
	ttsEmotion: string;
}

export interface ResolvedAudioUrls {
	ttsUrl: string;
	sttUrl: string;
	ttsEmotion: string;
}

// Bare emotion tag names chatterbox-turbo understands inline in the speech text (for example "[happy]
// Hello."); the server consumes the bracketed tag and never speaks it. The browser allowlist in
// public/voice-view.js (EMOTION_TAGS) is the same list.
export const TTS_EMOTION_TAGS = [
	"advertisement",
	"angry",
	"chuckle",
	"clear throat",
	"cough",
	"crying",
	"dramatic",
	"fear",
	"gasp",
	"groan",
	"happy",
	"laugh",
	"narration",
	"sarcastic",
	"shush",
	"sigh",
	"sniff",
	"surprised",
	"whispering",
] as const;
export type TtsEmotionTag = (typeof TTS_EMOTION_TAGS)[number];

export function isTtsEmotionTag(value: unknown): value is TtsEmotionTag {
	return typeof value === "string" && (TTS_EMOTION_TAGS as readonly string[]).includes(value);
}

function savedString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

export function loadSavedAudioUrls(dataDir: string): SavedAudioUrls {
	const saved = readSettingsFile(dataDir);
	return {
		tts: savedString(saved.ttsUrl),
		stt: savedString(saved.sttUrl),
		legacy: savedString(saved.audioUrl),
		ttsEmotion: savedString(saved.ttsEmotion),
	};
}

// Per service: a saved per-service value (including "" = off) wins, then a non-empty per-service env
// value (an empty env value counts as unset), then the saved legacy value, then the legacy env value.
function resolveOne(savedPerService: string | undefined, envPerService: string, savedLegacy: string | undefined, envLegacy: string): string {
	if (savedPerService !== undefined) return savedPerService;
	if (envPerService !== "") return envPerService;
	if (savedLegacy !== undefined) return savedLegacy;
	return envLegacy;
}

// The emotion resolves like one URL service with no legacy tier: a saved value (including "" = off)
// wins, then a non-empty env value, then off. A candidate that is not an allowlisted tag (a hand-edited
// settings.json or a mistyped env var) resolves to off rather than reaching the speech text.
function resolveTtsEmotion(saved: SavedAudioUrls, env: AudioUrlEnv): string {
	const candidate = (saved.ttsEmotion !== undefined ? saved.ttsEmotion : typeof env.ttsEmotion === "string" ? env.ttsEmotion : "").trim();
	return candidate === "" || isTtsEmotionTag(candidate) ? candidate : "";
}

export function resolveAudioUrls(saved: SavedAudioUrls, env: AudioUrlEnv): ResolvedAudioUrls {
	return {
		ttsUrl: resolveOne(saved.tts, env.ttsUrl, saved.legacy, env.legacyUrl),
		sttUrl: resolveOne(saved.stt, env.sttUrl, saved.legacy, env.legacyUrl),
		ttsEmotion: resolveTtsEmotion(saved, env),
	};
}

// Saves both addresses in one settings.json write. The optional ttsEmotion is written in that same write
// when given; when it is omitted (a URL-only save from an older client) the saved emotion is kept, so
// neither half of the settings wipes the other.
export function saveAudioUrls(dataDir: string, ttsUrl: string, sttUrl: string, ttsEmotion?: string): void {
	const { audioUrl: _legacyAudioUrl, ttsEmotion: savedEmotion, ...rest } = readSettingsFile(dataDir);
	const nextEmotion = ttsEmotion !== undefined ? ttsEmotion : savedString(savedEmotion);
	writeSettingsFile(dataDir, { ...rest, ttsUrl, sttUrl, ...(nextEmotion !== undefined ? { ttsEmotion: nextEmotion } : {}) });
}

// Empty = voice off. Otherwise a plain http or https base URL with no user name, password, query or fragment.
export function checkAudioUrl(url: unknown): { ok: true; url: string } | { ok: false; error: string } {
	if (typeof url !== "string") return { ok: false, error: "The voice server address must be text." };
	const value = url.trim();
	if (value === "") return { ok: true, url: "" };
	if (value.length > 300 || /\s/.test(value)) return { ok: false, error: "The voice server address must be one http or https address with no spaces." };
	let parsed: URL;
	try {
		parsed = new URL(value);
	} catch {
		return { ok: false, error: "The voice server address must be a full address, for example http://192.168.1.10:8085." };
	}
	if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.host || parsed.username || parsed.password || parsed.search || parsed.hash) {
		return { ok: false, error: "The voice server address must be http or https, with no user name, password, query or fragment." };
	}
	return { ok: true, url: value.replace(/\/+$/, "") };
}

// Empty = no emotion tag. Otherwise the exact bare allowlist name (no brackets, case-sensitive), mirroring
// checkAudioUrl's { ok, ... } / { ok: false, error } shape. Callers validate before saving anything.
export function checkTtsEmotion(value: unknown): { ok: true; emotion: string } | { ok: false; error: string } {
	if (typeof value !== "string") return { ok: false, error: "The voice style must be text." };
	const emotion = value.trim();
	if (emotion === "") return { ok: true, emotion: "" };
	if (!isTtsEmotionTag(emotion)) return { ok: false, error: `The voice style must be empty or one of: ${TTS_EMOTION_TAGS.join(", ")}.` };
	return { ok: true, emotion };
}
