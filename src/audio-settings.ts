import { readSettingsFile, writeSettingsFile } from "./settings.js";

// The audio.cpp addresses are GUI settings (settings.json keys "ttsUrl"/"sttUrl", with the legacy single
// key "audioUrl" from before the split). The environment (AUDIO_TTS_URL, AUDIO_STT_URL, and the legacy
// AUDIO_URL) only supplies defaults for services that have never been saved. An empty saved value for a
// service turns that service off, even when the environment sets an address for it.
export interface SavedAudioUrls {
	tts?: string;
	stt?: string;
	legacy?: string;
}

export interface AudioUrlEnv {
	ttsUrl: string;
	sttUrl: string;
	legacyUrl: string;
}

export interface ResolvedAudioUrls {
	ttsUrl: string;
	sttUrl: string;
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

export function resolveAudioUrls(saved: SavedAudioUrls, env: AudioUrlEnv): ResolvedAudioUrls {
	return {
		ttsUrl: resolveOne(saved.tts, env.ttsUrl, saved.legacy, env.legacyUrl),
		sttUrl: resolveOne(saved.stt, env.sttUrl, saved.legacy, env.legacyUrl),
	};
}

export function saveAudioUrls(dataDir: string, ttsUrl: string, sttUrl: string): void {
	const { audioUrl: _legacyAudioUrl, ...rest } = readSettingsFile(dataDir);
	writeSettingsFile(dataDir, { ...rest, ttsUrl, sttUrl });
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
