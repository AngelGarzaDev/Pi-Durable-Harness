import { readFileSync } from "node:fs";
import { DEFAULT_UPDATE_POLL_MS, parseUpdateChannel, parseUpdateMode } from "./update-check.js";
import type { UpdateChannel, UpdateMode } from "./update-plan.js";

// All runtime settings come from env vars. The API key is read from a file (Docker secret), never from an env var.
export interface Config {
	// Build identity (AU1): stamped into the image at build time (PDW_VERSION/GIT_SHA build args,
	// also OCI labels). "dev"/"unknown" for local source runs. Shown in the authenticated settings
	// payload so the owner (and the future update check, AU4) can tell what is running.
	version: string;
	gitSha: string;
	// AU4 read-only update check (docs/AUTO-UPDATE.md): off (default) never fetches; notify shows
	// current-vs-available in Settings; auto is the same app-side posture (the host updater applies,
	// scheduled by AU5 — the app never applies anything itself). Manifest URL empty = channel default.
	updateMode: UpdateMode;
	updateChannel: UpdateChannel;
	updateManifestUrl: string;
	updatePollMs: number;
	host: string;
	port: number;
	// TRUST_PROXY=1: behind a reverse proxy, use the first X-Forwarded-For entry as the client address for
	// login/reauth rate limits. Off by default (the proxy would otherwise let clients spoof their address).
	trustProxy: boolean;
	dataDir: string;
	apiKeyFile: string;
	// Optional Docker secrets for the other providers (files may be absent; browser-entered keys then apply).
	openaiApiKeyFile: string;
	metaApiKeyFile: string;
	model: string;
	runnerUrl: string;
	runnerTokenFile: string;
	// Agent VCS recording (docs/AGENT-VCS.md amendment 9): when on, the app posts tool ids to the runner,
	// which runs `avc record`/`avc snapshot` in the chat workspace. Off (default) installs no avc extension.
	avcRecording: boolean;
	tokenFile: string;
	masterKeyFile: string;
	// Repository the git_push tool pushes main to. Empty = pushing is off (the tool says so).
	gitRemoteUrl: string;
	// portal-mcp-server (remote machines over SSH). Empty portalUrl = the portal tools are off.
	portalUrl: string;
	portalTokenFile: string;
	// Admin API of the portal container (keygen, scan, host list). Empty = remote access is not configured.
	portalAdminUrl: string;
	portalAdminTokenFile: string;
	// audio.cpp server for voice (speech to text, text to speech). Empty audioUrl = voice is off.
	audioUrl: string;
	audioSttModel: string;
	audioTtsModel: string;
}

// One whitespace-free token, else the fallback (a version/SHA with spaces is a misconfiguration, not data).
function versionToken(value: string | undefined, fallback: string): string {
	const v = (value ?? "").trim();
	return v !== "" && !/\s/.test(v) ? v : fallback;
}

export function loadConfig(env = process.env): Config {
	return {
		version: versionToken(env.PDW_VERSION, "dev"),
		gitSha: versionToken(env.GIT_SHA, "unknown"),
		updateMode: parseUpdateMode(env.UPDATE_MODE),
		updateChannel: parseUpdateChannel(env.UPDATE_CHANNEL),
		updateManifestUrl: versionToken(env.UPDATE_MANIFEST_URL, ""),
		updatePollMs: Number(env.UPDATE_POLL_MS) > 0 ? Number(env.UPDATE_POLL_MS) : DEFAULT_UPDATE_POLL_MS,
		host: env.HOST ?? "127.0.0.1",
		port: Number(env.PORT ?? 8787),
		trustProxy: env.TRUST_PROXY === "1",
		dataDir: env.DATA_DIR ?? "./data",
		apiKeyFile: env.ANTHROPIC_API_KEY_FILE ?? "/run/secrets/anthropic_api_key",
		openaiApiKeyFile: env.OPENAI_API_KEY_FILE ?? "/run/secrets/openai_api_key",
		metaApiKeyFile: env.META_API_KEY_FILE ?? "/run/secrets/meta_api_key",
		model: env.ANTHROPIC_MODEL ?? "claude-haiku-5-5",
		runnerUrl: env.RUNNER_URL ?? "http://127.0.0.1:7000",
		runnerTokenFile: env.RUNNER_TOKEN_FILE ?? "/run/secrets/runner_token",
		avcRecording: env.AVC_RECORDING === "1",
		tokenFile: env.APP_TOKEN_FILE ?? "/run/secrets/app_token",
		masterKeyFile: env.MASTER_KEY_FILE ?? "/run/secrets/master_key",
		gitRemoteUrl: env.GIT_REMOTE_URL ?? "",
		portalUrl: env.PORTAL_URL ?? "",
		portalTokenFile: env.PORTAL_TOKEN_FILE ?? "/run/secrets/portal_token",
		portalAdminUrl: env.PORTAL_ADMIN_URL ?? "",
		portalAdminTokenFile: env.PORTAL_ADMIN_TOKEN_FILE ?? "/run/secrets/portal_admin_token",
		audioUrl: env.AUDIO_URL ?? "",
		audioSttModel: env.AUDIO_STT_MODEL ?? "citrinet-asr",
		audioTtsModel: env.AUDIO_TTS_MODEL ?? "chatterbox-turbo",
	};
}

// Shared secret the app sends to the runner. Read once at startup, never logged.
export function readRunnerToken(path: string): string {
	const token = readFileSync(path, "utf8").trim();
	if (token.length < 32) throw new Error(`Runner token at ${path} is missing or too short (need at least 32 characters)`);
	return token;
}

// Like readApiKey, but returns undefined when the file is missing or empty (a browser-entered key may replace it).
export function readOptionalApiKey(path: string): string | undefined {
	try {
		const key = readFileSync(path, "utf8").trim();
		return key.startsWith("sk-ant-") ? key : undefined;
	} catch {
		return undefined;
	}
}

// Like readOptionalApiKey, but for providers without a known key prefix (OpenAI, Meta): any non-empty
// single-token value counts. Returns undefined when the file is missing or empty.
export function readOptionalKey(path: string): string | undefined {
	try {
		const key = readFileSync(path, "utf8").trim();
		return key !== "" && !/\s/.test(key) ? key : undefined;
	} catch {
		return undefined;
	}
}

// Reads the key once at startup. Returns the trimmed value and never logs it.
export function readApiKey(path: string): string {
	const key = readFileSync(path, "utf8").trim();
	if (!key.startsWith("sk-ant-")) throw new Error(`Secret at ${path} is empty or not an Anthropic API key`);
	return key;
}
