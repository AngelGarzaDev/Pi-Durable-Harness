// Remote-machine access, fully local (Phase 4): the SSH private key lives in the encrypted secret store
// (base64-encoded, because the store rejects values with newlines), the configured hosts live in
// DATA_DIR/ssh/hosts.json, and commands run over SSH from this process (src/secrets/ssh-exec.ts) with strict
// fingerprint pinning. Nothing secret is returned to the browser: status carries the public key and
// fingerprints only.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	PORTAL_HOSTS_YAML_NAME,
	PORTAL_KNOWN_HOSTS_NAME,
	PORTAL_PRIVATE_KEY_NAME,
	PORTAL_PUBLIC_KEY_NAME,
	PortalConfigError,
	fingerprintSha256,
	generatePortalKeypair,
	knownHostsLine,
	validateHost,
	writeFileAtomic,
	type PortalHost,
} from "./portal-keys.js";
import { backupOnce } from "../lib/phase3-backup.js";
import type { SecretStore } from "./secret-store.js";
import { runSshExec, scanHostKey, type SshExecOptions, type SshExecResult, type SshHostKey } from "./ssh-exec.js";

export { PortalConfigError } from "./portal-keys.js";

// Same rule as the old portal admin scan: a hostname, an IPv4 address, or an IPv6 literal. Never leading "-".
const SCAN_HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$|^\d{1,3}(\.\d{1,3}){3}$|^[0-9a-f:]+$/i;
const PENDING_SCAN_TTL_MS = 600_000;

/** Secret-store names for the local SSH keypair. The private key is stored base64-encoded (no newlines). */
export const SSH_PRIVATE_KEY_SECRET = "ssh_private_key";
export const SSH_PUBLIC_KEY_SECRET = "ssh_public_key";

export interface PortalStatus {
	keyPresent: boolean;
	fingerprint: string;
	publicKey: string;
	hosts: { name: string; host: string; port: number; user: string; fingerprint: string }[];
	connected: boolean;
	error?: string;
}

export interface Scan {
	scanId: string;
	host: string;
	port: number;
	keyType: string;
	fingerprint: string;
}

export interface AddedHost {
	name: string;
	user: string;
	host: string;
	port: number;
	fingerprint: string;
	warning?: string | null;
}

/** Outcome of the one-time legacy import (see PortalStore.importLegacy). */
export interface PortalImportSummary {
	addedHosts: string[];
	skippedHosts: string[];
	keyImported: boolean;
	warnings: string[];
}

/** A configured host as persisted in hosts.json: the validated host plus its pinned key. */
interface StoredHost extends PortalHost {
	fingerprint: string;
	knownHostsLine: string;
}

interface PendingScan {
	host: string;
	port: number;
	key: SshHostKey;
	expiresAt: number;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Minimal shape check for a hosts.json entry; malformed entries are dropped, not fatal. */
function asStoredHost(raw: unknown): StoredHost | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const h = raw as Record<string, unknown>;
	if (typeof h.name !== "string" || h.name === "") return undefined;
	if (typeof h.host !== "string" || h.host === "") return undefined;
	if (typeof h.user !== "string" || h.user === "") return undefined;
	if (typeof h.port !== "number" || !Number.isInteger(h.port) || h.port < 1 || h.port > 65535) return undefined;
	if (typeof h.fingerprint !== "string" || h.fingerprint === "") return undefined;
	if (typeof h.knownHostsLine !== "string" || h.knownHostsLine === "") return undefined;
	return {
		name: h.name,
		host: h.host,
		port: h.port,
		user: h.user,
		strictHostKeyChecking: h.strictHostKeyChecking !== false,
		fingerprint: h.fingerprint,
		knownHostsLine: h.knownHostsLine,
	};
}

// ── legacy import helpers ────────────────────────────────────────────────

const IMPORT_FINGERPRINT_RE = /^SHA256:[A-Za-z0-9+/]+={0,2}$/;

interface ImportCandidate {
	name?: unknown;
	host?: unknown;
	port?: unknown;
	user?: unknown;
	fingerprint?: unknown;
	knownHostsLine?: unknown;
	strictHostKeyChecking?: unknown;
	sourceDir: string;
	source: string;
}

interface KnownHostPin {
	algo: string;
	base64: string;
	fingerprint: string;
}

/** fingerprintSha256 strips base64 padding; normalise an imported fingerprint the same way so comparisons agree. */
function normalizeFingerprint(fingerprint: string): string {
	return fingerprint.replace(/=+$/, "");
}

/** Parses known_hosts text into pins keyed by the exact host field (`host` or `[host]:port`). First pin per field wins. */
function parseKnownHosts(text: string): Map<string, KnownHostPin> {
	const pins = new Map<string, KnownHostPin>();
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || line.startsWith("#")) continue;
		const parts = line.split(/\s+/);
		if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) continue;
		const field = parts[0];
		if (pins.has(field)) continue;
		let fingerprint: string;
		try {
			fingerprint = fingerprintSha256(`${parts[1]} ${parts[2]}`);
		} catch {
			continue;
		}
		pins.set(field, { algo: parts[1], base64: parts[2], fingerprint });
	}
	return pins;
}

function readKnownHosts(dir: string, warnings: string[]): Map<string, KnownHostPin> {
	const path = join(dir, PORTAL_KNOWN_HOSTS_NAME);
	try {
		return parseKnownHosts(readFileSync(path, "utf8"));
	} catch (error) {
		if ((error as { code?: unknown }).code !== "ENOENT") warnings.push(`could not read known_hosts at ${path}: ${errorMessage(error)}`);
		return new Map();
	}
}

/** A scalar as renderHostsYaml writes it: JSON-quoted (valid YAML), bare, or single-quoted. */
function yamlScalar(value: string): string {
	const trimmed = value.trim();
	if (trimmed.startsWith('"')) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			if (typeof parsed === "string") return parsed;
		} catch {
			// fall through to the raw value
		}
		return trimmed.replace(/^"+|"+$/g, "");
	}
	if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1).replace(/''/g, "'");
	return trimmed;
}

/**
 * Small tolerant line parser for exactly the format renderHostsYaml produces (and the old portal admin
 * wrote): a `hosts:` mapping of quoted names to host/port/user (plus key/known_hosts/strict flags).
 */
function parseHostsYaml(text: string): Omit<ImportCandidate, "sourceDir" | "source">[] {
	const candidates: Omit<ImportCandidate, "sourceDir" | "source">[] = [];
	let current: Omit<ImportCandidate, "sourceDir" | "source"> | null = null;
	let inHosts = false;
	for (const rawLine of text.split(/\r?\n/)) {
		const trimmed = rawLine.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const indent = rawLine.length - rawLine.trimStart().length;
		if (indent === 0) {
			inHosts = trimmed === "hosts:";
			current = null;
			continue;
		}
		if (!inHosts) continue;
		if (indent <= 2) {
			const nameMatch = trimmed.match(/^(.+):$/);
			if (!nameMatch) continue;
			current = { name: yamlScalar(nameMatch[1]!) };
			candidates.push(current);
			continue;
		}
		if (!current) continue;
		const propMatch = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
		if (!propMatch) continue;
		const key = propMatch[1]!;
		const value = yamlScalar(propMatch[2]!);
		if (key === "host") current.host = value;
		else if (key === "user") current.user = value;
		else if (key === "port") current.port = Number(value);
		else if (key === "strict_host_key_checking") current.strictHostKeyChecking = value !== "false";
		// key / known_hosts and anything else: not needed for the local store.
	}
	return candidates;
}

export class PortalStore {
	private readonly pending = new Map<string, PendingScan>();

	constructor(
		private readonly dataDir: string,
		private readonly secretStore: SecretStore,
		private readonly deps: { scanHostKey?: typeof scanHostKey } = {},
	) {}

	/** Remote access is local now, so it is always configured. */
	get configured(): boolean {
		return true;
	}

	private hostsPath(): string {
		return join(this.dataDir, "ssh", "hosts.json");
	}

	private loadHosts(): StoredHost[] {
		const path = this.hostsPath();
		if (!existsSync(path)) return [];
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
		} catch (error) {
			throw new PortalConfigError(`Could not read the SSH hosts file at ${path}: ${errorMessage(error)}`);
		}
		const hosts = (parsed as { hosts?: unknown } | null)?.hosts;
		if (!Array.isArray(hosts)) throw new PortalConfigError(`Could not read the SSH hosts file at ${path}: expected an object with a "hosts" list.`);
		return hosts.map(asStoredHost).filter((h): h is StoredHost => h !== undefined);
	}

	private saveHosts(hosts: StoredHost[]): void {
		const path = this.hostsPath();
		mkdirSync(join(this.dataDir, "ssh"), { recursive: true });
		writeFileAtomic(path, JSON.stringify({ version: 1, hosts }, null, 2) + "\n", 0o600);
	}

	private privateKeyPem(): string | undefined {
		const stored = this.secretStore.read(SSH_PRIVATE_KEY_SECRET);
		if (stored === undefined) return undefined;
		return Buffer.from(stored, "base64").toString("utf8");
	}

	private publicKeyLine(): string {
		return this.secretStore.read(SSH_PUBLIC_KEY_SECRET) ?? "";
	}

	private requireKey(message = "No SSH key configured. Generate one under Remote access first."): string {
		const pem = this.privateKeyPem();
		if (pem === undefined) throw new PortalConfigError(message);
		return pem;
	}

	private findHost(name: string): StoredHost {
		const host = this.loadHosts().find((h) => h.name === name);
		if (!host) throw new PortalConfigError(`No host named "${name}".`);
		return host;
	}

	/** Public state for the browser. Never throws. */
	async status(connected = false): Promise<PortalStatus> {
		let hosts: StoredHost[] = [];
		let error: string | undefined;
		try {
			hosts = this.loadHosts();
		} catch (caught) {
			error = errorMessage(caught);
		}
		let keyPresent = false;
		let publicKey = "";
		let fingerprint = "";
		try {
			const pem = this.privateKeyPem();
			keyPresent = pem !== undefined;
			publicKey = this.publicKeyLine();
			fingerprint = publicKey ? fingerprintSha256(publicKey) : "";
		} catch (caught) {
			error ??= errorMessage(caught);
		}
		return {
			keyPresent,
			fingerprint,
			publicKey,
			hosts: hosts.map((h) => ({ name: h.name, host: h.host, port: h.port, user: h.user, fingerprint: h.fingerprint })),
			connected,
			...(error !== undefined ? { error } : {}),
		};
	}

	/** Creates the local SSH key in the encrypted secret store. Refuses to replace an existing key unless replace is true. */
	async keygen(replace: boolean): Promise<PortalStatus> {
		if (this.privateKeyPem() !== undefined && !replace) {
			throw new PortalConfigError("An SSH key already exists. Generate a replacement only if you mean to replace it — hosts pinned to the old key will then refuse connections.");
		}
		const kp = generatePortalKeypair();
		this.secretStore.set(SSH_PRIVATE_KEY_SECRET, Buffer.from(kp.privatePem, "utf8").toString("base64"));
		this.secretStore.set(SSH_PUBLIC_KEY_SECRET, kp.publicLine.trim());
		return this.status();
	}

	/** Scans a host's SSH key. The fingerprint is for the user to compare with the server before adding it. */
	async scan(hostInput: string, port: number): Promise<Scan> {
		const host = hostInput.trim();
		if (!SCAN_HOST_RE.test(host) || host.startsWith("-")) throw new PortalConfigError("Enter a hostname or IP address.");
		if (!Number.isInteger(port) || port < 1 || port > 65535) throw new PortalConfigError("Port must be 1 to 65535.");
		const key = await (this.deps.scanHostKey ?? scanHostKey)(host, port);
		const now = Date.now();
		for (const [id, pending] of this.pending) {
			if (pending.expiresAt <= now) this.pending.delete(id);
		}
		const scanId = randomBytes(18).toString("base64url");
		this.pending.set(scanId, { host, port, key, expiresAt: now + PENDING_SCAN_TTL_MS });
		return { scanId, host, port, keyType: key.algo, fingerprint: key.fingerprint };
	}

	/** Adds a host after the user confirmed the scanned fingerprint. The scanned key becomes the pin. */
	async addHost(input: { scanId: string; name: string; user: string; confirmFingerprint: string }): Promise<AddedHost> {
		const pending = this.pending.get(input.scanId);
		if (!pending || pending.expiresAt <= Date.now()) {
			this.pending.delete(input.scanId);
			throw new PortalConfigError("This scan has expired or was already used. Scan the host again.");
		}
		const validated = validateHost({ name: input.name, user: input.user, host: pending.host, port: pending.port });
		if (input.confirmFingerprint.trim() !== pending.key.fingerprint) {
			throw new PortalConfigError("The fingerprint does not match the scanned key. Check for a mistyped character, or scan again if the host key changed.");
		}
		const hosts = this.loadHosts();
		if (hosts.some((h) => h.name === validated.name)) throw new PortalConfigError(`A host named "${validated.name}" already exists.`);
		const entry: StoredHost = {
			...validated,
			fingerprint: pending.key.fingerprint,
			knownHostsLine: knownHostsLine(pending.host, pending.port, {
				keyType: pending.key.algo,
				keyBody: pending.key.base64,
				fingerprint: pending.key.fingerprint,
			}),
		};
		this.pending.delete(input.scanId);
		this.saveHosts([...hosts, entry]);
		return { name: entry.name, user: entry.user, host: entry.host, port: entry.port, fingerprint: entry.fingerprint };
	}

	/** Removes a host from hosts.json. */
	async removeHost(name: string): Promise<{ warning?: string | null }> {
		const hosts = this.loadHosts();
		if (!hosts.some((h) => h.name === name)) throw new PortalConfigError(`No host named "${name}".`);
		this.saveHosts(hosts.filter((h) => h.name !== name));
		return {};
	}

	/** Logs in with the local key (strict fingerprint pinning). Returns the remote output or throws the ssh error. */
	async test(name: string): Promise<string> {
		const host = this.findHost(name);
		const pem = this.requireKey();
		let result: SshExecResult;
		try {
			result = await runSshExec(host, pem, "echo pi-durable-web-ok", 10_000);
		} catch (error) {
			throw new PortalConfigError(errorMessage(error));
		}
		if (result.timedOut) throw new PortalConfigError(`Connection to ${host.user}@${host.host}:${host.port} timed out.`);
		if (result.exitCode !== 0) {
			throw new PortalConfigError(`The test command failed on "${name}" (exit ${result.exitCode}): ${(result.stderr || result.stdout).trim()}`);
		}
		return result.stdout.trim() || "pi-durable-web-ok";
	}

	/** Host names in configured order, for the MCP manager's ssh-<host> servers. */
	async listHostNames(): Promise<string[]> {
		const status = await this.status();
		if (status.error) throw new Error(status.error);
		return status.hosts.map((h) => h.name);
	}

	/** Runs a command on a configured host over SSH (used by the ssh-<host> MCP tools). */
	async runExec(name: string, command: string, timeoutMs?: number, options?: SshExecOptions): Promise<SshExecResult> {
		const host = this.loadHosts().find((h) => h.name === name);
		if (!host) throw new Error(`Unknown SSH host "${name}".`);
		const pem = this.privateKeyPem();
		if (pem === undefined) throw new Error("No SSH key configured.");
		return runSshExec(host, pem, command, timeoutMs, options);
	}

	/**
	 * One-time import of the old portal container's SSH key and host pins into the local store. Sources:
	 * stateDir/hosts.json (the old portal state volume) and legacyDir/hosts.yaml (the old portal-ssh
	 * volume). A successful run (i.e. at least one source file was present, even if every host was
	 * skipped) writes DATA_DIR/ssh/imported.json, so later calls are a no-op. When neither source file
	 * exists, nothing is written and a later call can still import. Existing local hosts win by name and
	 * the existing secret key is never replaced. Missing/corrupt source files become warnings, never
	 * throws; a failure to write the marker (or save the merged hosts) does throw. Exception (bug 10):
	 * a corrupt LOCAL hosts file aborts the whole import (warnings-only summary, no key import, no
	 * saveHosts, no marker) so the imported-only hosts can never overwrite it; if the file vanished
	 * between loadHosts and the existsSync check (ENOENT race), the import proceeds as before.
	 */
	importLegacy(stateDir: string, legacyDir: string): PortalImportSummary | undefined {
		const sshDir = join(this.dataDir, "ssh");
		const markerPath = join(sshDir, "imported.json");
		if (existsSync(markerPath)) return undefined;
		const stateHostsPath = join(stateDir, "hosts.json");
		const legacyHostsPath = join(legacyDir, PORTAL_HOSTS_YAML_NAME);
		const hasStateHosts = existsSync(stateHostsPath);
		const hasLegacyHosts = existsSync(legacyHostsPath);
		if (!hasStateHosts && !hasLegacyHosts) return undefined;

		const warnings: string[] = [];
		const addedHosts: string[] = [];
		const skippedHosts: string[] = [];

		let existing: StoredHost[] = [];
		try {
			existing = this.loadHosts();
		} catch (error) {
			warnings.push(`could not read the existing local SSH hosts: ${errorMessage(error)}`);
			if (existsSync(this.hostsPath())) {
				warnings.push("legacy import aborted: fix or remove the local SSH hosts file, then restart");
				return { addedHosts: [], skippedHosts: [], keyImported: false, warnings };
			}
		}
		const takenNames = new Set(existing.map((h) => h.name));

		const candidates: ImportCandidate[] = [];
		if (hasStateHosts) {
			try {
				const parsed: unknown = JSON.parse(readFileSync(stateHostsPath, "utf8")) as unknown;
				const list: unknown[] | null = Array.isArray(parsed)
					? parsed
					: typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { hosts?: unknown }).hosts)
						? ((parsed as { hosts: unknown[] }).hosts)
						: null;
				if (list === null) {
					warnings.push(`skipped ${stateHostsPath}: expected a JSON object with a "hosts" list or a bare array.`);
				} else {
					for (const entry of list) {
						if (typeof entry === "object" && entry !== null) {
							const r = entry as Record<string, unknown>;
							candidates.push({
								name: r.name,
								host: r.host,
								port: r.port,
								user: r.user,
								fingerprint: r.fingerprint,
								knownHostsLine: r.knownHostsLine,
								strictHostKeyChecking: r.strictHostKeyChecking,
								sourceDir: stateDir,
								source: stateHostsPath,
							});
						} else {
							candidates.push({ sourceDir: stateDir, source: stateHostsPath });
						}
					}
				}
			} catch (error) {
				warnings.push(`could not read ${stateHostsPath}: ${errorMessage(error)}`);
			}
		}
		if (hasLegacyHosts) {
			try {
				for (const c of parseHostsYaml(readFileSync(legacyHostsPath, "utf8"))) {
					candidates.push({ ...c, sourceDir: legacyDir, source: legacyHostsPath });
				}
			} catch (error) {
				warnings.push(`could not read ${legacyHostsPath}: ${errorMessage(error)}`);
			}
		}

		const knownByDir = new Map<string, Map<string, KnownHostPin>>();
		const knownFor = (dir: string): Map<string, KnownHostPin> => {
			let pins = knownByDir.get(dir);
			if (!pins) {
				pins = readKnownHosts(dir, warnings);
				knownByDir.set(dir, pins);
			}
			return pins;
		};

		const added: StoredHost[] = [];
		for (const candidate of candidates) {
			const displayName = typeof candidate.name === "string" && candidate.name.trim() ? candidate.name.trim() : "?";
			let validated: PortalHost;
			try {
				validated = validateHost({
					name: candidate.name,
					host: candidate.host,
					port: candidate.port,
					user: candidate.user,
					strictHostKeyChecking: candidate.strictHostKeyChecking,
				} as unknown as Partial<PortalHost>);
			} catch (error) {
				skippedHosts.push(displayName);
				warnings.push(`skipped host "${displayName}" from ${candidate.source}: ${errorMessage(error)}`);
				continue;
			}
			const field = validated.port === 22 ? validated.host : `[${validated.host}]:${validated.port}`;
			const pin = knownFor(candidate.sourceDir).get(field);
			const entryFingerprintRaw = typeof candidate.fingerprint === "string" ? candidate.fingerprint.trim() : "";
			const entryFingerprint = IMPORT_FINGERPRINT_RE.test(entryFingerprintRaw) ? normalizeFingerprint(entryFingerprintRaw) : undefined;
			if (entryFingerprint && pin && entryFingerprint !== normalizeFingerprint(pin.fingerprint)) {
				skippedHosts.push(validated.name);
				warnings.push(
					`skipped host "${validated.name}" from ${candidate.source}: fingerprint ${entryFingerprint} does not match the known_hosts pin ${pin.fingerprint} for ${field} (possible host key change)`,
				);
				continue;
			}
			const fingerprint = entryFingerprint ?? (pin ? normalizeFingerprint(pin.fingerprint) : undefined);
			if (!fingerprint) {
				skippedHosts.push(validated.name);
				warnings.push(`skipped host "${validated.name}" from ${candidate.source}: no fingerprint in the entry and no matching known_hosts line for ${field}`);
				continue;
			}
			const entryLine = typeof candidate.knownHostsLine === "string" ? candidate.knownHostsLine.trim() : "";
			const knownLine = entryLine || (pin ? `${field} ${pin.algo} ${pin.base64}` : "");
			if (!knownLine) {
				skippedHosts.push(validated.name);
				warnings.push(`skipped host "${validated.name}" from ${candidate.source}: no knownHostsLine in the entry and no matching known_hosts line for ${field}`);
				continue;
			}
			if (takenNames.has(validated.name)) {
				skippedHosts.push(validated.name);
				warnings.push(`skipped host "${validated.name}" from ${candidate.source}: a host with that name already exists locally`);
				continue;
			}
			takenNames.add(validated.name);
			added.push({ ...validated, fingerprint, knownHostsLine: knownLine });
			addedHosts.push(validated.name);
		}

		let keyImported = false;
		let privatePresent = false;
		try {
			privatePresent = this.secretStore.read(SSH_PRIVATE_KEY_SECRET) !== undefined;
		} catch (error) {
			warnings.push(`could not read the existing SSH key secret: ${errorMessage(error)}`);
			privatePresent = true;
		}
		if (!privatePresent) {
			for (const dir of [stateDir, legacyDir]) {
				const keyPath = join(dir, PORTAL_PRIVATE_KEY_NAME);
				if (!existsSync(keyPath)) continue;
				let pem: string;
				try {
					pem = readFileSync(keyPath, "utf8").trim();
				} catch (error) {
					warnings.push(`could not read SSH key at ${keyPath}: ${errorMessage(error)}`);
					continue;
				}
				if (!pem.includes("-----BEGIN")) {
					warnings.push(`skipped SSH key at ${keyPath}: not a PEM private key`);
					continue;
				}
				try {
					this.secretStore.set(SSH_PRIVATE_KEY_SECRET, Buffer.from(pem, "utf8").toString("base64"));
				} catch (error) {
					warnings.push(`could not store the imported SSH key from ${keyPath}: ${errorMessage(error)}`);
					continue;
				}
				keyImported = true;
				try {
					if (this.secretStore.read(SSH_PUBLIC_KEY_SECRET) === undefined) {
						const pubPath = join(dir, PORTAL_PUBLIC_KEY_NAME);
						if (existsSync(pubPath)) {
							const pubLine = readFileSync(pubPath, "utf8").split(/\r?\n/)[0]?.trim() ?? "";
							if (pubLine) this.secretStore.set(SSH_PUBLIC_KEY_SECRET, pubLine);
						}
					}
				} catch (error) {
					warnings.push(`could not import the SSH public key from ${join(dir, PORTAL_PUBLIC_KEY_NAME)}: ${errorMessage(error)}`);
				}
				break;
			}
		}

		// .bak-phase3 backup of the local hosts file before the merged save rewrites it (skipped when
		// the file did not exist or a backup already exists); see src/lib/phase3-backup.ts.
		if (added.length > 0) {
			backupOnce(this.hostsPath());
			this.saveHosts([...existing, ...added]);
		}
		const summary: PortalImportSummary = { addedHosts, skippedHosts, keyImported, warnings };
		mkdirSync(sshDir, { recursive: true });
		writeFileAtomic(
			markerPath,
			JSON.stringify({ version: 1, importedAt: new Date().toISOString(), addedHosts, skippedHosts, keyImported, warnings }, null, 2) + "\n",
			0o600,
		);
		return summary;
	}
}
