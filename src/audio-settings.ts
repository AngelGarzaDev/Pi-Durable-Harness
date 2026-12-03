import { readSettingsFile, writeSettingsFile } from "./settings.js";

// The audio.cpp address is a GUI setting (settings.json key "audioUrl"). AUDIO_URL in the environment is only the
// default for an install that has never saved one. An empty saved value turns voice off, even if AUDIO_URL is set.
export function loadAudioUrl(dataDir: string): string | undefined {
	const v = readSettingsFile(dataDir).audioUrl;
	return typeof v === "string" ? v : undefined;
}

export function saveAudioUrl(dataDir: string, url: string): void {
	writeSettingsFile(dataDir, { ...readSettingsFile(dataDir), audioUrl: url });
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
