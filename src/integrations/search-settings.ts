// Search-engine settings (the Settings page): which pi-web-access provider the built-in web server uses,
// that provider's API key, and an optional self-hosted endpoint (SearXNG). The provider choice lives only in
// pi-web-access's web-search.json (its config dir is the sandbox tmpfs home), so the app generates that file
// at spawn through the runner files seam; keys/base URL ride the server environment from the secret store.
// Non-secret fields (provider, base URL) live in search-settings.json; keys live ONLY in the encrypted secret
// store under search_<provider>_api_key and are never returned to the browser (payloads carry has-key booleans).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "../lib/json-file.js";

export interface SearchProviderDef {
	id: string;
	label: string;
	/** Environment variable pi-web-access reads the key from (null = keyless provider). */
	envKey: string | null;
	/** The provider needs a key to work (exa/duckduckgo/searxng work without one). */
	needsKey: boolean;
	/** The provider accepts a custom/self-hosted base URL. */
	customUrl?: boolean;
}

export const SEARCH_PROVIDERS: readonly SearchProviderDef[] = [
	{ id: "exa", label: "Exa (default, no key needed)", envKey: "EXA_API_KEY", needsKey: false },
	{ id: "brave", label: "Brave Search", envKey: "BRAVE_API_KEY", needsKey: true },
	{ id: "tavily", label: "Tavily", envKey: "TAVILY_API_KEY", needsKey: true },
	{ id: "firecrawl", label: "Firecrawl", envKey: "FIRECRAWL_API_KEY", needsKey: true },
	{ id: "jina", label: "Jina AI Reader search", envKey: "JINA_API_KEY", needsKey: true },
	{ id: "kagi", label: "Kagi Search", envKey: "KAGI_API_KEY", needsKey: true },
	{ id: "linkup", label: "Linkup", envKey: "LINKUP_API_KEY", needsKey: true },
	{ id: "parallel", label: "Parallel Web Search", envKey: "PARALLEL_API_KEY", needsKey: true },
	{ id: "perplexity", label: "Perplexity Sonar", envKey: "PERPLEXITY_API_KEY", needsKey: true },
	{ id: "searxng", label: "SearXNG (self-hosted)", envKey: null, needsKey: false, customUrl: true },
	{ id: "duckduckgo", label: "DuckDuckGo (keyless)", envKey: null, needsKey: false },
];

export function searchProviderDef(id: string): SearchProviderDef | undefined {
	return SEARCH_PROVIDERS.find((p) => p.id === id);
}

export function isSearchProviderId(value: unknown): value is string {
	return typeof value === "string" && searchProviderDef(value) !== undefined;
}

/** Secret-store name for a provider's key (matches SECRET_NAME_RE: lowercase, ≤40 chars). */
export function searchSecretName(providerId: string): string {
	return `search_${providerId}_api_key`;
}

export interface SearchSettingsData {
	provider?: string;
	baseUrl?: string;
}

const SETTINGS_FILE = "search-settings.json";

function cleanBaseUrl(raw: unknown): { url?: string; error?: string } {
	if (raw === undefined || raw === null || raw === "") return {};
	if (typeof raw !== "string") return { error: "Base URL must be text." };
	const trimmed = raw.trim();
	if (!trimmed) return {};
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		return { error: `Not a valid URL: ${trimmed}` };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return { error: "Base URL must be http(s)." };
	if (url.username || url.password) return { error: "Base URL must not embed credentials — put nothing secret in a URL." };
	if (trimmed.includes("?") || trimmed.includes("#") || url.search || url.hash) return { error: "Base URL must not carry a query or fragment." };
	return { url: url.href.replace(/\/+$/, "") };
}

export class SearchSettings {
	constructor(private readonly dataDir: string) {}

	load(): SearchSettingsData {
		try {
			const raw = JSON.parse(readFileSync(join(this.dataDir, SETTINGS_FILE), "utf8")) as Record<string, unknown>;
			const data: SearchSettingsData = {};
			if (isSearchProviderId(raw.provider)) data.provider = raw.provider;
			const url = cleanBaseUrl(raw.baseUrl).url;
			if (url) data.baseUrl = url;
			return data;
		} catch {
			return {};
		}
	}

	/** Validates the whole patch before writing anything; returns an error string or undefined on success. */
	save(patch: { provider?: unknown; baseUrl?: unknown }): string | undefined {
		const current = this.load();
		const next: SearchSettingsData = { ...current };
		if (patch.provider !== undefined && patch.provider !== null) {
			if (patch.provider === "") delete next.provider;
			else if (!isSearchProviderId(patch.provider)) return `Unknown search provider: ${String(patch.provider)}`;
			else next.provider = patch.provider;
		}
		if (patch.baseUrl !== undefined) {
			const checked = cleanBaseUrl(patch.baseUrl);
			if (checked.error) return checked.error;
			// The base URL is only meaningful for the self-hosted provider; never store it dormant for others.
			if (checked.url && next.provider === "searxng") next.baseUrl = checked.url;
			else delete next.baseUrl;
		} else if (next.provider !== "searxng") {
			delete next.baseUrl;
		}
		writeJsonAtomic(join(this.dataDir, SETTINGS_FILE), next, { mode: 0o600, mkdir: true });
		return undefined;
	}
}

/** The generated pi-web-access config file content carrying the provider choice (plus the SearXNG ssrf block) ("{}" = no file needed). */
export function buildSearchConfigJson(data: SearchSettingsData): string {
	const out: Record<string, unknown> = {};
	if (data.provider) out.provider = data.provider;
	// SearXNG is the self-hosted/custom-endpoint provider. In the runner sandbox the
	// search process has no resolver of its own, so its SSRF pre-check fails with
	// "Failed to resolve" for LAN-only hostnames. trustEnvProxy makes the upstream
	// validator skip the local lookup and trust the env egress proxy (the default
	// no-proxy-param path: proxy undefined -> shouldTrustEnvProxy), which resolves
	// and routes to the LAN host. Scoped to searxng selections only; the ssrf block
	// is process-global while selected (IP literals still asserted, localhost still
	// blocked, and the egress proxy re-checks addresses on ports 80/443 only).
	if (data.provider === "searxng") out.ssrf = { trustEnvProxy: true };
	return JSON.stringify(out);
}

interface SecretReader {
	has(name: string): boolean;
	read(name: string): string | undefined;
}

/** Environment for the web server spawn: the selected provider's key (from the secret store) and the
 * self-hosted base URL for SearXNG. Nothing else is injected, and no other provider's key ever leaks in. */
export function searchEnvFor(data: SearchSettingsData, store: SecretReader): Record<string, string> {
	const env: Record<string, string> = {};
	const def = data.provider ? searchProviderDef(data.provider) : undefined;
	if (def?.envKey) {
		const name = searchSecretName(def.id);
		if (store.has(name)) {
			const value = store.read(name);
			if (value) env[def.envKey] = value;
		}
	}
	if (data.provider === "searxng" && data.baseUrl) env.SEARXNG_BASE_URL = data.baseUrl;
	return env;
}

export interface SearchSettingsPayload {
	provider: string;
	baseUrl: string | null;
	providers: { id: string; label: string; hasKey: boolean; needsKey: boolean; customUrl: boolean }[];
}

/** Browser payload: provider list with has-key booleans only — key VALUES never leave the server. */
export function buildSearchPayload(data: SearchSettingsData, store: Pick<SecretReader, "has">): SearchSettingsPayload {
	return {
		provider: data.provider ?? "",
		baseUrl: data.baseUrl ?? null,
		providers: SEARCH_PROVIDERS.map((p) => ({
			id: p.id,
			label: p.label,
			hasKey: p.envKey !== null && store.has(searchSecretName(p.id)),
			needsKey: p.needsKey,
			customUrl: p.customUrl === true,
		})),
	};
}
