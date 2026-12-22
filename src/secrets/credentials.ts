import { rmSync } from "node:fs";
import type { AuthOperationOptions, Credential, CredentialInfo, CredentialStore } from "@earendil-works/pi-ai";
import { backupCorruptOnce, readJsonFile, writeJsonAtomic } from "../lib/json-file.js";
import { backupOnce } from "../lib/phase3-backup.js";
import { ANTHROPIC_SECRET_NAME, META_SECRET_NAME, OPENAI_SECRET_NAME, type SecretStore } from "./secret-store.js";
import { customProviderSecretName, isCustomProviderIdShape, isRegisteredCustomProviderId, registeredCustomProviderIdsList } from "../chats/settings.js";

// Providers with a browser-entered key. The secret-store name is where the key lives when the store is on.
export const PROVIDER_SECRET_BY_ID: Record<string, string> = { anthropic: ANTHROPIC_SECRET_NAME, openai: OPENAI_SECRET_NAME, meta: META_SECRET_NAME };
export const PROVIDER_IDS = Object.keys(PROVIDER_SECRET_BY_ID);
export function isProviderId(v: unknown): v is string {
	return typeof v === "string" && Object.hasOwn(PROVIDER_SECRET_BY_ID, v);
}

// Credential store for pi-ai, persisted to one JSON file (mode 600) in the app data dir.
// Provider keys live in the encrypted store instead (LayeredCredentialStore below); this file now holds
// only non-provider credentials, plus any legacy provider plaintext until startup migration/purge runs.
// The file is never served over HTTP and its contents are never logged.
// Writes are serialized per provider; each write goes to a temp file and is renamed over the old one.
export class FileCredentialStore implements CredentialStore {
	private map = new Map<string, Credential>();
	private chains = new Map<string, Promise<unknown>>();

	constructor(readonly path: string) {
		// A corrupt credentials.json must not crash-loop startup (the harness builds this store on
		// every boot): start empty, log, and keep a .bak-corrupt copy so the next save cannot
		// silently destroy the unreadable original. Malformed entries are dropped, never kept:
		// a null entry would otherwise throw in list() on c.type.
		const result = readJsonFile(path);
		if (result.status === "ok") {
			if (!result.value || typeof result.value !== "object" || Array.isArray(result.value)) {
				const backedUp = backupCorruptOnce(path);
				console.error(`credentials.json does not contain an object; starting with an empty credential store${backedUp ? ` (copy kept at ${path}.bak-corrupt)` : ""}.`);
				return;
			}
			const dropped: string[] = [];
			for (const [id, cred] of Object.entries(result.value as Record<string, unknown>)) {
				if (cred && typeof cred === "object" && !Array.isArray(cred) && typeof (cred as { type?: unknown }).type === "string") this.map.set(id, cred as Credential);
				else dropped.push(id);
			}
			if (dropped.length > 0) {
				const backedUp = backupCorruptOnce(path);
				console.error(`credentials.json: dropped ${dropped.length} malformed ${dropped.length === 1 ? "entry" : "entries"} (${dropped.join(", ")}); starting without ${dropped.length === 1 ? "it" : "them"}${backedUp ? ` (copy kept at ${path}.bak-corrupt)` : ""}.`);
			}
		} else if (result.status === "corrupt") {
			if (!(result.error instanceof SyntaxError)) throw result.error;
			const backedUp = backupCorruptOnce(path);
			console.error(`credentials.json is corrupt; starting with an empty credential store${backedUp ? ` (copy kept at ${path}.bak-corrupt)` : ""}:`, result.error);
		}
	}

	private serial<T>(providerId: string, task: () => Promise<T>): Promise<T> {
		const previous = this.chains.get(providerId) ?? Promise.resolve();
		const queued = previous.catch(() => {}).then(task);
		this.chains.set(providerId, queued);
		return queued;
	}

	private persist(): void {
		// An empty store has no file at all (instead of a lingering "{}"), so a purged/deleted last
		// credential never leaves a credentials.json behind.
		if (this.map.size === 0) {
			rmSync(this.path, { force: true });
			return;
		}
		writeJsonAtomic(this.path, Object.fromEntries(this.map), { mode: 0o600, newline: true, mkdir: true });
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		return this.map.get(providerId);
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		options?.signal?.throwIfAborted();
		return [...this.map].map(([providerId, c]) => ({ providerId, type: c.type }));
	}

	modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();
		return this.serial(providerId, async () => {
			const next = await fn(this.map.get(providerId));
			if (next === undefined) return this.map.get(providerId);
			this.map.set(providerId, next);
			this.persist();
			return next;
		});
	}

	delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		options?.signal?.throwIfAborted();
		return this.serial(providerId, async () => {
			if (this.map.delete(providerId)) this.persist();
		});
	}

	// Startup purge: removes the given provider ids (by default the three store-backed providers) from the
	// in-memory map and from disk. If no entries remain, the file is deleted; otherwise it is rewritten
	// without them. Returns how many entries were removed. For the startup path, before serving.
	purgeProviders(providerIds: readonly string[] = PROVIDER_IDS): number {
		let removed = 0;
		for (const id of providerIds) if (this.map.delete(id)) removed++;
		if (removed > 0) this.persist();
		else if (this.map.size === 0) rmSync(this.path, { force: true });
		return removed;
	}
}

// Provider keys live only in the encrypted store (src/secrets/secret-store.ts): the store is mandatory at startup
// (openSecretStore throws without a master key), so there is no credentials.json fallback for providers any
// more. Non-provider credentials still delegate to the file store. A legacy plaintext provider key may sit
// in credentials.json only until the startup steps below run: migrate() moves it into the store, then both
// migrate() and importSecretFileKeys() purge provider plaintext from the file.
export class LayeredCredentialStore implements CredentialStore {
	private chain: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly file: FileCredentialStore,
		private readonly secrets: SecretStore,
	) {}

	private useStore(providerId: string): boolean {
		// Builtin providers and custom OpenAI-compatible providers (PLAN PROV1, slug-shaped ids)
		// keep their keys only in the encrypted store; anything else stays in the legacy file.
		return isProviderId(providerId) || isCustomProviderIdShape(providerId);
	}

	private secretName(providerId: string): string {
		return PROVIDER_SECRET_BY_ID[providerId] ?? customProviderSecretName(providerId);
	}

	private serial<T>(task: () => Promise<T>): Promise<T> {
		const queued = this.chain.catch(() => {}).then(task);
		this.chain = queued;
		return queued;
	}

	// Provider ids present in credentials.json that the startup purge removes: builtins plus
	// slug-shaped custom ids (PLAN PROV1), whose layered reads already ignore the file.
	private async fileProviderIds(): Promise<string[]> {
		const infos = await this.file.list();
		return infos.map((info) => info.providerId).filter((id) => isProviderId(id) || isCustomProviderIdShape(id));
	}

	// True when credentials.json holds any provider entry the startup purge would remove.
	private async hasFileProviderEntries(): Promise<boolean> {
		return (await this.fileProviderIds()).length > 0;
	}

	// .bak-phase3 copies of both files this startup step may rewrite, taken once before the first
	// secrets.set/purge of a run that will rewrite (src/lib/phase3-backup.ts). Never logs file contents.
	private backupBeforeRewrite(): void {
		backupOnce(this.file.path);
		backupOnce(this.secrets.path);
	}

	// Removes provider plaintext left in credentials.json (startup only, after migrate()/import).
	// Logs the entry count only, never a value.
	private async purgeFileProviders(): Promise<number> {
		const ids = [...PROVIDER_IDS, ...(await this.fileProviderIds()).filter((id) => !PROVIDER_IDS.includes(id))];
		const removed = this.file.purgeProviders(ids);
		if (removed > 0) console.log(`credentials: removed ${removed} plaintext provider ${removed === 1 ? "entry" : "entries"} from credentials.json`);
		return removed;
	}

	async read(providerId: string, options?: AuthOperationOptions): Promise<Credential | undefined> {
		if (this.useStore(providerId)) {
			const key = this.secrets.read(this.secretName(providerId));
			return key === undefined ? undefined : { type: "api_key", key };
		}
		return this.file.read(providerId, options);
	}

	async list(options?: AuthOperationOptions): Promise<readonly CredentialInfo[]> {
		const fromFile = (await this.file.list(options)).filter((info) => !isProviderId(info.providerId) && !isCustomProviderIdShape(info.providerId));
		const storeIds = [...PROVIDER_IDS, ...registeredCustomProviderIdsList().filter((id) => !PROVIDER_IDS.includes(id))];
		const fromStore = storeIds.filter((id) => this.secrets.has(this.secretName(id))).map((providerId) => ({ providerId, type: "api_key" as const }));
		return [...fromStore, ...fromFile];
	}

	modify(
		providerId: string,
		fn: (current: Credential | undefined) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		if (!this.useStore(providerId)) return this.file.modify(providerId, fn, options);
		options?.signal?.throwIfAborted();
		return this.serial(async () => {
			const current = await this.read(providerId);
			const next = await fn(current);
			if (next === undefined) return current;
			if (next.type !== "api_key" || !next.key) throw new Error(`Only API keys can be stored for ${providerId}.`);
			this.secrets.set(this.secretName(providerId), next.key);
			return next;
		});
	}

	// Startup step: moves a legacy plaintext provider key from credentials.json into the store when the
	// store has no key for that provider yet, then purges every provider entry from the file (moved keys,
	// duplicates of a stored key, and non-api_key leftovers alike). Returns true when a key was moved.
	async migrate(): Promise<boolean> {
		// Work out first whether this run will rewrite either file (a movable legacy key rewrites the
		// secret store; any provider plaintext entry makes the purge rewrite credentials.json), so the
		// .bak-phase3 backups land before the first write — and only then.
		const movable: { id: string; key: string }[] = [];
		for (const id of PROVIDER_IDS) {
			if (this.secrets.has(this.secretName(id))) continue;
			const legacy = await this.file.read(id);
			if (legacy?.type !== "api_key" || !legacy.key) continue;
			movable.push({ id, key: legacy.key });
		}
		if (movable.length > 0 || (await this.hasFileProviderEntries())) this.backupBeforeRewrite();
		let moved = false;
		for (const { id, key } of movable) {
			this.secrets.set(this.secretName(id), key);
			moved = true;
		}
		await this.purgeFileProviders();
		return moved;
	}

	// Startup step, after migrate(): imports Docker secret-file values (read by the caller, never logged
	// here) for providers whose store slot is still empty. A stored/browser or just-migrated key always
	// wins: an existing store key is never overwritten. The secret files themselves are host-managed and
	// are not deleted. Provider plaintext is then purged from credentials.json as in migrate().
	// Returns the provider ids imported (ids only, no values).
	async importSecretFileKeys(values: Readonly<Partial<Record<string, string | undefined>>>): Promise<string[]> {
		// As in migrate(): only back up when this run will rewrite a file (an importable secret-file
		// key, or provider plaintext for the purge), and do so before the first set/purge.
		const importable = PROVIDER_IDS.filter((id) => values[id] && !this.secrets.has(this.secretName(id)));
		if (importable.length > 0 || (await this.hasFileProviderEntries())) this.backupBeforeRewrite();
		const imported: string[] = [];
		for (const id of importable) {
			this.secrets.set(this.secretName(id), values[id]!);
			imported.push(id);
		}
		await this.purgeFileProviders();
		return imported;
	}

	async delete(providerId: string, options?: AuthOperationOptions): Promise<void> {
		if (this.useStore(providerId)) {
			options?.signal?.throwIfAborted();
			this.secrets.remove(this.secretName(providerId));
			return;
		}
		return this.file.delete(providerId, options);
	}
}

// ---- Provider key set / clear / status, used by the WebSocket messages (src/server.ts). ----
import type { MutableModels } from "@earendil-works/pi-ai";

// Where a provider's key comes from: a browser-entered key, the Docker secret, or nothing.
export async function providerKeySource(credentials: CredentialStore, providerId: string, hasSecret: boolean): Promise<"browser" | "secret" | "none"> {
	if (await credentials.read(providerId)) return "browser";
	return hasSecret ? "secret" : "none";
}
export async function anthropicKeySource(credentials: CredentialStore, hasSecret: boolean): Promise<"browser" | "secret" | "none"> {
	return providerKeySource(credentials, "anthropic", hasSecret);
}

export type KeyStatus = { source: "browser" | "secret" | "none"; hint?: string };

// Only the format is checked here: no live call is made, so setting a key costs nothing.
export function checkKeyFormat(key: string): string | undefined {
	return checkProviderKeyFormat("anthropic", key);
}

export function checkProviderKeyFormat(providerId: string, key: string): string | undefined {
	if (providerId === "anthropic") {
		if (!key.startsWith("sk-ant-")) return "Key must start with sk-ant-.";
		if (key.length < 20 || key.length > 300 || /\s/.test(key)) return "Key has an unexpected length or contains spaces.";
		return undefined;
	}
	if (providerId === "openai") {
		if (!key.startsWith("sk-")) return "Key must start with sk-.";
		if (key.length < 20 || key.length > 400 || /\s/.test(key)) return "Key has an unexpected length or contains spaces.";
		return undefined;
	}
	if (providerId === "meta") {
		// Meta key format is not documented in pi-ai; accept any plausible single token.
		if (key.length < 16 || key.length > 400 || /\s/.test(key)) return "Key has an unexpected length or contains spaces.";
		return undefined;
	}
	if (isRegisteredCustomProviderId(providerId)) {
		// Registered custom OpenAI-compatible providers (PLAN PROV1) have no documented key format; accept any plausible single token (like Meta above). An unregistered slug stays "Unknown provider." below.
		if (!key || key.length > 512 || /\s/.test(key) || /[\u0000-\u001f\u007f]/.test(key)) return "Key has an unexpected length or contains spaces.";
		return undefined;
	}
	return "Unknown provider.";
}

// Stores the key through pi-ai's own api_key login (the same path Pi's /login uses).
export async function setProviderKey(models: MutableModels, providerId: string, key: string): Promise<void> {
	await models.login(providerId, "api_key", {
		prompt: async () => key,
		notify: () => {},
	});
}
export async function setAnthropicKey(models: MutableModels, key: string): Promise<void> {
	return setProviderKey(models, "anthropic", key);
}

export async function clearProviderKey(models: MutableModels, providerId: string): Promise<void> {
	await models.logout(providerId);
}
export async function clearAnthropicKey(models: MutableModels): Promise<void> {
	return clearProviderKey(models, "anthropic");
}

// Never returns the key: only where it comes from and its last four characters, so the user can tell keys apart.
export async function providerStatus(credentials: CredentialStore, providerId: string, hasSecret: boolean): Promise<KeyStatus> {
	const source = await providerKeySource(credentials, providerId, hasSecret);
	if (source !== "browser") return { source };
	const stored = await credentials.read(providerId);
	const key = stored && stored.type === "api_key" ? stored.key : undefined;
	return { source, hint: key ? "…" + key.slice(-4) : undefined };
}
export async function anthropicStatus(credentials: CredentialStore, hasSecret: boolean): Promise<KeyStatus> {
	return providerStatus(credentials, "anthropic", hasSecret);
}
