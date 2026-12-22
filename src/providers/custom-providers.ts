// PLAN PROV1: custom OpenAI-compatible providers added from the browser. Definitions are
// non-secret JSON in providers.json (data dir); an optional API key lives only in the
// encrypted secret store under <id>_api_key (src/secrets/credentials.ts), never in this
// file, in settings payloads, or in logs. Each definition compiles to a pi-ai provider
// (createProvider + the OpenAI-completions implementation) and is registered in the
// running Models object at startup and on every save, so a new provider is usable at once.
import { join } from "node:path";
import { createProvider, type Provider } from "@earendil-works/pi-ai/models";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import type { ApiKeyAuth, Model } from "@earendil-works/pi-ai";
import { readJsonObjectFile, writeJsonAtomic } from "../lib/json-file.js";
import { isCustomProviderIdShape, registerCustomProviderId, unregisterCustomProviderId } from "../chats/settings.js";

export type CustomProviderDef = {
	id: string;
	name?: string;
	baseUrl: string;
	models: string[];
	contextWindow?: number;
	maxTokens?: number;
};

export const DEFAULT_CUSTOM_CONTEXT_WINDOW = 128000;
export const DEFAULT_CUSTOM_MAX_TOKENS = 8192;

const ID_ERROR = "Provider id must be a lowercase slug (a-z, 0-9, _) up to 32 characters and not a built-in provider.";
const NAME_ERROR = "Provider name must be text up to 80 characters.";
export const BASE_URL_ERROR = "Provider base URL must be a valid http(s) URL.";
const MODELS_ERROR = "Add at least one model id.";
const CONTEXT_ERROR = "Context window must be a whole number between 1000 and 4000000.";
const MAX_TOKENS_ERROR = "Max tokens must be a whole number between 1 and 1000000.";

// A provider base URL the server may call: http(s), a real host, and no embedded
// credentials (a key belongs in the secret store, never in a URL that gets logged).
export function checkCustomBaseUrl(v: unknown): { ok: true; url: string } | { ok: false } {
	if (typeof v !== "string") return { ok: false };
	let url: URL;
	try {
		url = new URL(v.trim());
	} catch {
		return { ok: false };
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false };
	if (!url.hostname || url.username || url.password || url.search || url.hash) return { ok: false };
	return { ok: true, url: url.href.replace(/\/+$/, "") };
}

// Validates one definition as sent by the browser (or read back from providers.json).
// The returned def is normalized: trimmed id/name/baseUrl, model ids trimmed and
// de-duplicated in first-seen order, unset limits omitted.
export function checkCustomProviderDef(raw: unknown): { ok: true; def: CustomProviderDef } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Provider settings must be an object." };
	const r = raw as Record<string, unknown>;
	const id = typeof r.id === "string" ? r.id.trim() : "";
	if (!isCustomProviderIdShape(id)) return { ok: false, error: ID_ERROR };
	let name: string | undefined;
	if (r.name !== undefined) {
		if (typeof r.name !== "string" || r.name.trim().length > 80) return { ok: false, error: NAME_ERROR };
		name = r.name.trim() || undefined;
	}
	const base = checkCustomBaseUrl(r.baseUrl);
	if (!base.ok) return { ok: false, error: BASE_URL_ERROR };
	if (!Array.isArray(r.models) || r.models.some((m) => typeof m !== "string" || m.trim().length > 200)) return { ok: false, error: MODELS_ERROR };
	const models: string[] = [];
	for (const m of r.models as string[]) {
		const modelId = m.trim();
		if (modelId && !models.includes(modelId)) models.push(modelId);
	}
	if (models.length === 0) return { ok: false, error: MODELS_ERROR };
	let contextWindow: number | undefined;
	if (r.contextWindow !== undefined) {
		if (typeof r.contextWindow !== "number" || !Number.isInteger(r.contextWindow) || r.contextWindow < 1000 || r.contextWindow > 4000000) return { ok: false, error: CONTEXT_ERROR };
		contextWindow = r.contextWindow;
	}
	let maxTokens: number | undefined;
	if (r.maxTokens !== undefined) {
		if (typeof r.maxTokens !== "number" || !Number.isInteger(r.maxTokens) || r.maxTokens < 1 || r.maxTokens > 1000000) return { ok: false, error: MAX_TOKENS_ERROR };
		maxTokens = r.maxTokens;
	}
	return { ok: true, def: { id, ...(name ? { name } : {}), baseUrl: base.url, models, ...(contextWindow !== undefined ? { contextWindow } : {}), ...(maxTokens !== undefined ? { maxTokens } : {}) } };
}

// Hand-written api-key auth mirroring pi-ai's envApiKeyAuth (not exported from the
// package root): a stored credential wins, else the <ID>_API_KEY environment variable.
// ctx.env is async (installed auth/types.d.ts). The key is never logged.
export function customProviderApiKeyAuth(def: CustomProviderDef): ApiKeyAuth {
	const label = def.name ?? def.id;
	const envName = def.id.toUpperCase() + "_API_KEY";
	return {
		name: label + " API key",
		login: async (interaction) => {
			interaction.signal.throwIfAborted();
			const key = await interaction.prompt({ type: "secret", message: "Enter " + label + " API key" });
			interaction.signal.throwIfAborted();
			return { type: "api_key", key };
		},
		resolve: async ({ ctx, credential, signal }) => {
			signal.throwIfAborted();
			if (credential?.key) return { auth: { apiKey: credential.key }, env: credential.env, source: "stored credential" };
			const value = await ctx.env(envName);
			signal.throwIfAborted();
			if (value) return { auth: { apiKey: value }, source: envName };
			return undefined;
		},
	};
}

// Compiles a definition to a pi-ai provider: the OpenAI-completions implementation speaking
// to the user's base URL, with the manual model list. Cost is unknown (0), reasoning off,
// compat auto-detected from the base URL by pi-ai when unset.
export function compileCustomProvider(def: CustomProviderDef): Provider<"openai-completions"> {
	const models: Model<"openai-completions">[] = def.models.map((id) => ({
		id,
		name: id,
		api: "openai-completions",
		provider: def.id,
		baseUrl: def.baseUrl,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		reasoning: false,
		contextWindow: def.contextWindow ?? DEFAULT_CUSTOM_CONTEXT_WINDOW,
		maxTokens: def.maxTokens ?? DEFAULT_CUSTOM_MAX_TOKENS,
	}));
	return createProvider<"openai-completions">({
		id: def.id,
		...(def.name ? { name: def.name } : {}),
		baseUrl: def.baseUrl,
		auth: { apiKey: customProviderApiKeyAuth(def) },
		models,
		api: openAICompletionsApi(),
	});
}

// Non-secret provider definitions in providers.json. Loading registers each valid id in
// the settings registry (src/chats/settings.ts) so saved model selections resolve;
// corrupt files start empty (readJsonObjectFile already warned + kept a .bak-corrupt
// copy) and invalid entries are skipped individually.
export class CustomProviderStore {
	private defs = new Map<string, CustomProviderDef>();
	private registered = new Set<string>();
	private readonly path: string;

	constructor(private readonly dataDir: string) {
		this.path = join(dataDir, "providers.json");
		this.load();
	}

	private load(): void {
		const raw = readJsonObjectFile(this.path, "providers.json");
		const list = raw.providers;
		if (list === undefined) return;
		if (!Array.isArray(list)) {
			console.error("providers.json: providers must be a list; starting empty.");
			return;
		}
		list.forEach((entry, index) => {
			const checked = checkCustomProviderDef(entry);
			if (!checked.ok) {
				console.error("providers.json: skipped invalid provider entry at index " + index + ".");
				return;
			}
			if (this.defs.has(checked.def.id)) {
				console.error("providers.json: skipped duplicate provider id " + checked.def.id + ".");
				return;
			}
			this.defs.set(checked.def.id, checked.def);
			this.markRegistered(checked.def.id);
		});
	}

	list(): CustomProviderDef[] {
		return [...this.defs.values()].map((d) => ({ ...d, models: [...d.models] }));
	}

	get(id: string): CustomProviderDef | undefined {
		const def = this.defs.get(id);
		return def ? { ...def, models: [...def.models] } : undefined;
	}

	ids(): string[] {
		return [...this.defs.keys()];
	}

	private markRegistered(id: string): void {
		if (!this.registered.has(id)) {
			this.registered.add(id);
			registerCustomProviderId(id);
		}
	}

	private unmarkRegistered(id: string): void {
		if (this.registered.delete(id)) unregisterCustomProviderId(id);
	}

	set(def: CustomProviderDef): void {
		// Persist first: a failed disk write throws before the map or the registry change,
		// so a refused save leaves no half-live definition behind.
		const clean = { ...def, models: [...def.models] };
		const next = [...this.defs.values()].filter((d) => d.id !== def.id);
		next.push(clean);
		this.persistList(next);
		this.defs.set(def.id, clean);
		this.markRegistered(def.id);
	}

	remove(id: string): boolean {
		if (!this.defs.has(id)) return false;
		this.persistList([...this.defs.values()].filter((d) => d.id !== id));
		this.defs.delete(id);
		this.unmarkRegistered(id);
		return true;
	}

	// Test helper / shutdown: forget ids registered by this store (does not touch disk).
	dispose(): void {
		for (const id of [...this.registered]) this.unmarkRegistered(id);
	}

	private persistList(defs: CustomProviderDef[]): void {
		writeJsonAtomic(this.path, { providers: defs.map((d) => ({ ...d, models: [...d.models] })) }, { mkdir: true });
	}
}

export type CustomProviderTestResult = { ok: true; models: string[] } | { ok: false; error: string };

// Ephemeral connection test: GET {baseUrl}/models with the supplied-or-stored key in the
// Authorization header only. Nothing is saved and the key is never logged or returned;
// the reply carries model ids or a plain error.
export async function testCustomProviderConnection(baseUrl: unknown, apiKey?: string, fetchImpl: typeof fetch = fetch): Promise<CustomProviderTestResult> {
	const base = checkCustomBaseUrl(baseUrl);
	if (!base.ok) return { ok: false, error: BASE_URL_ERROR };
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 15000);
	try {
		const res = await fetchImpl(base.url + "/models", {
			headers: { accept: "application/json", ...(apiKey ? { authorization: "Bearer " + apiKey } : {}) },
			signal: controller.signal,
			redirect: "error",
		});
		if (!res.ok) return { ok: false, error: "Provider returned HTTP " + res.status + "." };
		let body: unknown;
		try {
			body = await res.json();
		} catch {
			return { ok: false, error: "Provider response was not JSON." };
		}
		const data = (body as { data?: unknown } | null)?.data;
		if (!Array.isArray(data)) return { ok: false, error: "Provider response did not list any models." };
		const models: string[] = [];
		for (const entry of data) {
			const id = entry && typeof entry === "object" ? (entry as { id?: unknown }).id : undefined;
			if (typeof id === "string" && id.trim() && !models.includes(id.trim())) models.push(id.trim());
		}
		if (models.length === 0) return { ok: false, error: "Provider response did not list any models." };
		return { ok: true, models };
	} catch {
		return { ok: false, error: "Could not reach the provider at " + base.url + "." };
	} finally {
		clearTimeout(timer);
	}
}
