import { readSettingsFile, writeSettingsFile } from "../chats/settings.js";
import { FOLDER_RE } from "../../shared/confine.js";

// The audio.cpp addresses are GUI settings (settings.json keys "ttsUrl"/"sttUrl", with the legacy single
// key "audioUrl" from before the split). The environment (AUDIO_TTS_URL, AUDIO_STT_URL, and the legacy
// AUDIO_URL) only supplies defaults for services that have never been saved. An empty saved value for a
// service turns that service off, even when the environment sets an address for it. The TTS emotion tag
// (settings.json key "ttsEmotion", env AUDIO_TTS_EMOTION) follows the same pattern without a legacy tier:
// a saved value (including "" = off) wins, then the env value, then off.
// The TTS model follows the same saved-wins pattern as the URLs and emotion: a saved value (settings.json
// key "ttsModel") wins, then the AUDIO_TTS_MODEL env value, then this default. An empty saved value clears
// the saved override back to the env/default tier. The default turbo model cannot clone (the audio.cpp GGUF
// build rejects a voice field), so voice cloning is only ever requested for a non-default model.
export const DEFAULT_TTS_MODEL = "chatterbox-turbo";
// The model-name pattern is the shared folder-name pattern (1-64 letters/digits/dots/dashes/underscores
// starting with a letter or digit), defined once in shared/confine.ts; the dedupe guard forbids a second
// copy of the literal outside shared/.
export const TTS_MODEL_RE = FOLDER_RE;

// The default-model gate is case-insensitive: a saved "Chatterbox-Turbo" is still the turbo model,
// which rejects a voice field, so every gate asks this instead of comparing strings directly.
export function isTurboTtsModel(model: unknown): boolean {
	return typeof model === "string" && model.trim().toLowerCase() === DEFAULT_TTS_MODEL;
}

export function isValidTtsModel(value: unknown): value is string {
	return typeof value === "string" && TTS_MODEL_RE.test(value.trim());
}

export interface SavedAudioUrls {
	tts?: string;
	stt?: string;
	legacy?: string;
	ttsEmotion?: string;
	ttsModel?: string;
}

export interface AudioUrlEnv {
	ttsUrl: string;
	sttUrl: string;
	legacyUrl: string;
	ttsEmotion: string;
	ttsModel?: string;
}

export interface ResolvedAudioUrls {
	ttsUrl: string;
	sttUrl: string;
	ttsEmotion: string;
	ttsModel: string;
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
		ttsModel: savedString(saved.ttsModel),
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

// The model resolves like the emotion with the turbo default as the last tier: a valid saved value wins,
// then a valid env value, then the default. An invalid candidate (a hand-edited settings.json or a mistyped
// env var) falls through to the next tier rather than reaching the speech request.
function resolveTtsModel(saved: SavedAudioUrls, env: AudioUrlEnv): string {
	if (isValidTtsModel(saved.ttsModel)) return saved.ttsModel.trim();
	if (isValidTtsModel(env.ttsModel)) return env.ttsModel.trim();
	return DEFAULT_TTS_MODEL;
}

export function resolveAudioUrls(saved: SavedAudioUrls, env: AudioUrlEnv): ResolvedAudioUrls {
	return {
		ttsUrl: resolveOne(saved.tts, env.ttsUrl, saved.legacy, env.legacyUrl),
		sttUrl: resolveOne(saved.stt, env.sttUrl, saved.legacy, env.legacyUrl),
		ttsEmotion: resolveTtsEmotion(saved, env),
		ttsModel: resolveTtsModel(saved, env),
	};
}

// Saves both addresses in one settings.json write. The optional ttsEmotion is written in that same write
// when given; when it is omitted (a URL-only save from an older client) the saved emotion is kept, so
// neither half of the settings wipes the other.
export function saveAudioUrls(dataDir: string, ttsUrl: string, sttUrl: string, ttsEmotion?: string, ttsModel?: string): void {
	const { audioUrl: _legacyAudioUrl, ttsEmotion: savedEmotion, ttsModel: savedModel, ...rest } = readSettingsFile(dataDir);
	const nextEmotion = ttsEmotion !== undefined ? ttsEmotion : savedString(savedEmotion);
	const nextModel = ttsModel !== undefined ? ttsModel : savedString(savedModel);
	writeSettingsFile(dataDir, { ...rest, ttsUrl, sttUrl, ...(nextEmotion !== undefined ? { ttsEmotion: nextEmotion } : {}), ...(nextModel ? { ttsModel: nextModel } : {}) });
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
// Empty = clear the saved model (back to the env/default tier). Otherwise free text of up to 64 chars:
// letters, numbers, dot, underscore or hyphen, starting with a letter or number (for example the original
// Chatterbox model name a sidecar serves). Mirrors checkTtsEmotion's shape; callers validate before saving.
export function checkTtsModel(value: unknown): { ok: true; model: string } | { ok: false; error: string } {
	if (typeof value !== "string") return { ok: false, error: "The TTS model must be text." };
	const model = value.trim();
	if (model === "") return { ok: true, model: "" };
	if (model.length > 64 || !TTS_MODEL_RE.test(model)) {
		return { ok: false, error: "The TTS model must be empty or up to 64 characters: letters, numbers, dot, underscore or hyphen, starting with a letter or number." };
	}
	return { ok: true, model };
}

export function checkTtsEmotion(value: unknown): { ok: true; emotion: string } | { ok: false; error: string } {
	if (typeof value !== "string") return { ok: false, error: "The voice style must be text." };
	const emotion = value.trim();
	if (emotion === "") return { ok: true, emotion: "" };
	if (!isTtsEmotionTag(emotion)) return { ok: false, error: `The voice style must be empty or one of: ${TTS_EMOTION_TAGS.join(", ")}.` };
	return { ok: true, emotion };
}
