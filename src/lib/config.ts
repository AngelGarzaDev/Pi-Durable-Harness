import { readFileSync } from "node:fs";
import { BlockList, isIP } from "node:net";

// All runtime settings come from env vars. The API key is read from a file (Docker secret), never from an env var.
export interface Config {
	// Build identity (AU1): stamped into the image at build time (PDW_VERSION/GIT_SHA build args,
	// also OCI labels). "dev"/"unknown" for local source runs. Shown in the authenticated settings
	// payload so the owner can tell what is running.
	version: string;
	gitSha: string;
	host: string;
	port: number;
	// TRUST_PROXY=1: behind a reverse proxy, use the last X-Forwarded-For entry as the client address for
	// login/reauth rate limits — but only when the direct peer is in trustedProxyCidrs (Report 3 bug 5:
	// trusting X-Forwarded-For from any peer let a direct client mint a fresh login bucket per attempt by
	// rotating the header). Off by default; with an empty TRUSTED_PROXY_CIDRS list no peer is trusted, so
	// the socket IP is always the key (fail-safe shared bucket behind the proxy until configured).
	trustProxy: boolean;
	trustedProxyCidrs: TrustedProxyCidrs;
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
	// Repository the github_push tool pushes main to. Empty = pushing is off (the tool says so).
	gitRemoteUrl: string;
	// audio.cpp servers for voice (speech to text, text to speech). AUDIO_URL is the legacy single
	// address for both services; AUDIO_TTS_URL/AUDIO_STT_URL set each service separately. Empty = off.
	// AUDIO_TTS_EMOTION is the default chatterbox-turbo emotion tag (a bare allowlist name such as "happy";
	// empty = no tag); a saved GUI value wins over it (see src/integrations/audio-settings.ts).
	audioUrl: string;
	audioTtsUrl: string;
	audioSttUrl: string;
	audioSttModel: string;
	audioTtsModel: string;
	audioTtsEmotion: string;
	// Smart Turn end-of-turn service (V0-4): TURN_SERVICE_URL is its base address, empty = off
	// (the turn client then answers "done" at once — silence-only endpointing). TURN_FALLBACK_SILENCE_MS
	// is how long T1 waits in silence before closing a turn anyway when the service says "not done"
	// or is unavailable; default 3000 (the 3 s total-quiet cap in the T1 card).
	turnServiceUrl: string;
	turnFallbackSilenceMs: number;
	// Server barge-in (B2): VOICE_INTERRUPT_MODE=steer keeps the interrupted run alive
	// (the barge turn's spoken submit steers it); anything else is the default stop.
	voiceInterruptMode: "stop" | "steer";
}

// One whitespace-free token, else the fallback (a version/SHA with spaces is a misconfiguration, not data).
function versionToken(value: string | undefined, fallback: string): string {
	const v = (value ?? "").trim();
	return v !== "" && !/\s/.test(v) ? v : fallback;
}

// The IPv4 address inside an IPv4-mapped IPv6 address (::ffff:a.b.c.d), or undefined. Socket peer
// addresses arrive mapped on dual-stack listeners, and Node's BlockList matches an IPv4 address against
// IPv6 rules too, so mapped peers are checked as IPv4 (same normalisation as runner/egress.ts mappedIPv4;
// URL collapses the dotted form to hex groups, so handle that too).
function mappedIPv4(address: string): string | undefined {
	const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
	if (dotted) return isIP(dotted[1]!) === 4 ? dotted[1] : undefined;
	let host: string;
	try {
		host = new URL(`http://[${address}]/`).hostname.slice(1, -1);
	} catch {
		return undefined;
	}
	const m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
	if (!m) return undefined;
	const n = (parseInt(m[1]!, 16) * 65536 + parseInt(m[2]!, 16)) >>> 0;
	return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

export interface TrustedProxyCidrs {
	v4: BlockList;
	v6: BlockList;
}

// TRUSTED_PROXY_CIDRS: comma-separated IPv4/IPv6 CIDRs or bare IPs (a bare IP is a /32 or /128).
// Invalid entries are ignored, matching this file's silent-fallback style (versionToken above): a
// mistyped entry must not widen trust, and an entirely invalid list just fails safe to "trust nobody".
export function parseTrustedProxyCidrs(value: string | undefined): TrustedProxyCidrs {
	const trusted: TrustedProxyCidrs = { v4: new BlockList(), v6: new BlockList() };
	if (!value) return trusted;
	for (const raw of value.split(",")) {
		const entry = raw.trim();
		if (!entry) continue;
		const slash = entry.lastIndexOf("/");
		let addr = slash >= 0 ? entry.slice(0, slash) : entry;
		let prefixText = slash >= 0 ? entry.slice(slash + 1) : undefined;
		let family = isIP(addr);
		if (family === 0) continue;
		let prefix: number;
		if (prefixText === undefined) {
			prefix = family === 4 ? 32 : 128;
		} else {
			if (!/^\d+$/.test(prefixText)) continue;
			prefix = Number(prefixText);
			if (prefix > (family === 4 ? 32 : 128)) continue;
		}
		if (family === 6) {
			const v4 = mappedIPv4(addr);
			if (v4) {
				if (prefixText !== undefined && prefix < 96) continue;
				addr = v4;
				prefix = family === 6 && prefixText === undefined ? 32 : prefix - 96;
				family = 4;
			}
		}
		trusted[family === 4 ? "v4" : "v6"].addSubnet(addr, prefix, family === 4 ? "ipv4" : "ipv6");
	}
	return trusted;
}

// True only when the direct socket peer sits inside a configured trusted-proxy range. IPv4-mapped IPv6
// peers are checked against the IPv4 ranges (see mappedIPv4).
export function isTrustedProxyPeer(peer: string | undefined, trusted: TrustedProxyCidrs): boolean {
	if (!peer) return false;
	const family = isIP(peer);
	if (family === 6) {
		const v4 = mappedIPv4(peer);
		if (v4) return trusted.v4.check(v4, "ipv4");
		return trusted.v6.check(peer, "ipv6");
	}
	return family === 4 ? trusted.v4.check(peer, "ipv4") : false;
}

// The login/reauth rate-limit key: the LAST X-Forwarded-For entry only when TRUST_PROXY=1 AND the direct
// peer is a trusted proxy. Last, not first: a reverse proxy APPENDS the address it saw to any client-
// supplied XFF, so the rightmost entry is the one the trusted proxy itself wrote (a client-supplied first
// entry would be spoofable through the proxy — Report 3 bug 5 follow-up from review). A proxy that replaces
// the header sends a single entry, where last == first. Otherwise the socket peer address ("unknown" with
// no peer). An empty trusted list therefore keeps every client on its socket IP. Pure, so the trust rules
// are unit-testable without booting the server.
export function proxyClientKey(input: {
	trustProxy: boolean;
	trustedProxyCidrs: TrustedProxyCidrs;
	forwardedFor: string | string[] | undefined;
	peer: string | undefined;
}): string {
	if (input.trustProxy && isTrustedProxyPeer(input.peer, input.trustedProxyCidrs)) {
		const entries = (Array.isArray(input.forwardedFor) ? input.forwardedFor.join(",") : input.forwardedFor)?.split(",");
		const last = entries?.[entries.length - 1]?.trim();
		if (last && /^[0-9a-fA-F:.]+$/.test(last)) return last;
	}
	return input.peer ?? "unknown";
}

// VOICE_INTERRUPT_MODE: only the exact token "steer" selects steer mode; the default is stop.
function voiceInterruptMode(value: string | undefined): "stop" | "steer" {
	return (value ?? "").trim() === "steer" ? "steer" : "stop";
}

// TURN_FALLBACK_SILENCE_MS: decimal digits only, at most 60000 ms, else the 3000 default
// (a typo must not make turns hang or close instantly; 0 is allowed and means close at once).
function turnFallbackSilenceMs(value: string | undefined): number {
	const text = (value ?? "").trim();
	if (!/^\d+$/.test(text)) return 3000;
	const n = Number(text);
	return n <= 60000 ? n : 3000;
}

export function loadConfig(env = process.env): Config {
	return {
		version: versionToken(env.PDW_VERSION, "dev"),
		gitSha: versionToken(env.GIT_SHA, "unknown"),
		host: env.HOST ?? "127.0.0.1",
		port: Number(env.PORT ?? 8787),
		trustProxy: env.TRUST_PROXY === "1",
		trustedProxyCidrs: parseTrustedProxyCidrs(env.TRUSTED_PROXY_CIDRS),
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
		audioUrl: env.AUDIO_URL ?? "",
		audioTtsUrl: env.AUDIO_TTS_URL ?? "",
		audioSttUrl: env.AUDIO_STT_URL ?? "",
		audioSttModel: env.AUDIO_STT_MODEL ?? "citrinet-asr",
		audioTtsModel: env.AUDIO_TTS_MODEL ?? "chatterbox-turbo",
		audioTtsEmotion: (env.AUDIO_TTS_EMOTION ?? "").trim(),
		turnServiceUrl: (env.TURN_SERVICE_URL ?? "").trim(),
		turnFallbackSilenceMs: turnFallbackSilenceMs(env.TURN_FALLBACK_SILENCE_MS),
		voiceInterruptMode: voiceInterruptMode(env.VOICE_INTERRUPT_MODE),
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
