import { readFileSync } from "node:fs";

// All runtime settings come from env vars. The API key is read from a file (Docker secret), never from an env var.
export interface Config {
	host: string;
	port: number;
	dataDir: string;
	apiKeyFile: string;
	// Optional Docker secrets for the other providers (files may be absent; browser-entered keys then apply).
	openaiApiKeyFile: string;
	metaApiKeyFile: string;
	model: string;
	runnerUrl: string;
	runnerTokenFile: string;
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

export function loadConfig(env = process.env): Config {
	return {
		host: env.HOST ?? "127.0.0.1",
		port: Number(env.PORT ?? 8787),
		dataDir: env.DATA_DIR ?? "./data",
		apiKeyFile: env.ANTHROPIC_API_KEY_FILE ?? "/run/secrets/anthropic_api_key",
		openaiApiKeyFile: env.OPENAI_API_KEY_FILE ?? "/run/secrets/openai_api_key",
		metaApiKeyFile: env.META_API_KEY_FILE ?? "/run/secrets/meta_api_key",
		model: env.ANTHROPIC_MODEL ?? "claude-haiku-5-5",
		runnerUrl: env.RUNNER_URL ?? "http://127.0.0.1:7000",
		runnerTokenFile: env.RUNNER_TOKEN_FILE ?? "/run/secrets/runner_token",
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
