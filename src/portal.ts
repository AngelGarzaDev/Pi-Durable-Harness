// Remote-machine access (portal-mcp-server). The app owns the SSH key and the host list: it generates the key in the
// browser flow, pins each host's key after the user confirms its fingerprint, and writes hosts.yaml and known_hosts into
// the shared portal-ssh volume. The portal container reads those files read-only. The app's own ssh test uses the same key.
// State lives in DATA_DIR/portal-hosts.json (the source of truth). Nothing secret is returned to the browser.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
	PortalConfigError, generatePortalKeypair, pickScannedKey, knownHostsLine, validateHost, writeFileAtomic,
	writeHostFiles, writeKeypair, portalFilePaths, fingerprintSha256, PORTAL_SSH_DIR_IN_CONTAINER,
	type PortalHost, type ScannedKey, type PortalFiles,
} from "./portal-keys.js";

export const SCAN_TTL_MS = 10 * 60 * 1000;
const SCAN_HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$|^\d{1,3}(\.\d{1,3}){3}$|^[0-9a-f:]+$/i;

export interface StoredHost extends PortalHost {
	/** The pinned known_hosts line, so known_hosts can be rewritten without a new scan. */
	knownHostsLine: string;
	fingerprint: string;
}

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

interface PendingScan extends Scan {
	key: ScannedKey;
	expires: number;
}

/** Runs ssh-keyscan. Injected in tests; the default runs the binary with no shell. */
export type Keyscanner = (host: string, port: number) => Promise<string>;
/** Runs an ssh login with the app key. Resolves with the output or rejects with the error text. */
export type SshTester = (host: string, port: number, user: string, knownHostsFile: string, keyFile: string) => Promise<string>;
/** Calls a tool on the portal MCP server. Injected so tests need no portal. Returns a message or undefined. */
export type PortalCaller = (tool: string, args: Record<string, unknown>) => Promise<{ isError: boolean; text: string }>;

export const defaultKeyscanner: Keyscanner = (host, port) =>
	new Promise((resolve, reject) => {
		execFile("ssh-keyscan", ["-T", "5", "-p", String(port), host], { timeout: 15_000 }, (error, stdout, stderr) => {
			if (error) reject(new PortalConfigError(stderr.trim() || error.message));
			else resolve(stdout);
		});
	});

export const defaultSshTester: SshTester = (host, port, user, knownHostsFile, keyFile) =>
	new Promise((resolve, reject) => {
		const args = [
			"-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", `UserKnownHostsFile=${knownHostsFile}`,
			"-o", "IdentitiesOnly=yes", "-o", "ConnectTimeout=8", "-i", keyFile, "-p", String(port), `${user}@${host}`,
			"echo pi-durable-web-ok",
		];
		execFile("ssh", args, { timeout: 20_000 }, (error, stdout, stderr) => {
			// ssh's own message (e.g. "Permission denied") is shown to the user; it contains no key material.
			if (error) reject(new PortalConfigError(stderr.trim() || error.message));
			else resolve(stdout.trim());
		});
	});

export class PortalStore {
	private scans = new Map<string, PendingScan>();

	constructor(
		private readonly dataDir: string,
		/** Directory shared with the portal container (the app's view). */
		private readonly sshDir: string,
		private readonly opts: {
			keyscan?: Keyscanner;
			ssh?: SshTester;
			caller?: PortalCaller;
			now?: () => number;
		} = {},
	) {}

	private get statePath(): string {
		return join(this.dataDir, "portal-hosts.json");
	}

	private files(): PortalFiles {
		return portalFilePaths(this.sshDir);
	}

	loadHosts(): StoredHost[] {
		if (!existsSync(this.statePath)) return [];
		const data = JSON.parse(readFileSync(this.statePath, "utf8")) as { hosts?: StoredHost[] };
		return Array.isArray(data.hosts) ? data.hosts : [];
	}

	private saveHosts(hosts: StoredHost[]): void {
		mkdirSync(this.dataDir, { recursive: true });
		writeFileAtomic(this.statePath, JSON.stringify({ hosts }, null, 2) + "\n", 0o600);
		this.writeFiles(hosts);
	}

	/** Rewrites hosts.yaml and known_hosts from the stored hosts. */
	private writeFiles(hosts: StoredHost[]): void {
		const plain: PortalHost[] = hosts.map(({ name, host, port, user, strictHostKeyChecking }) => ({ name, host, port, user, strictHostKeyChecking }));
		writeHostFiles(this.sshDir, plain, hosts.map((h) => h.knownHostsLine));
	}

	keyPresent(): boolean {
		return existsSync(this.files().privateKey) && existsSync(this.files().publicKey);
	}

	status(connected = false, error?: string): PortalStatus {
		const present = this.keyPresent();
		const publicKey = present ? readFileSync(this.files().publicKey, "utf8").trim() : "";
		return {
			keyPresent: present,
			fingerprint: present ? fingerprintSha256(publicKey) : "",
			publicKey,
			hosts: this.loadHosts().map((h) => ({ name: h.name, host: h.host, port: h.port, user: h.user, fingerprint: h.fingerprint })),
			connected,
			...(error ? { error } : {}),
		};
	}

	/** Creates the app key. Refuses to replace an existing key unless replace is true (the old key's logins stop working). */
	keygen(replace: boolean): PortalStatus {
		if (this.keyPresent() && !replace) throw new PortalConfigError("A key already exists. Replacing it stops logins that use the old key.");
		mkdirSync(this.sshDir, { recursive: true });
		writeKeypair(this.sshDir, generatePortalKeypair());
		// known_hosts and hosts.yaml must exist for the portal to start, even with no hosts yet.
		this.writeFiles(this.loadHosts());
		return this.status();
	}

	/** Scans a host's SSH key. Returns the fingerprint for the user to compare with the server. */
	async scan(hostInput: string, portInput: number): Promise<Scan> {
		const host = hostInput.trim();
		if (!SCAN_HOST_RE.test(host) || host.startsWith("-")) throw new PortalConfigError("Enter a hostname or IP address.");
		const port = portInput === undefined ? 22 : Number(portInput);
		if (!Number.isInteger(port) || port < 1 || port > 65535) throw new PortalConfigError("Port must be 1 to 65535.");
		const output = await (this.opts.keyscan ?? defaultKeyscanner)(host, port);
		const key = pickScannedKey(output);
		if (!key) throw new PortalConfigError(`No SSH host key found at ${host}:${port}.`);
		const now = (this.opts.now ?? Date.now)();
		for (const [id, s] of this.scans) if (s.expires <= now) this.scans.delete(id);
		const scanId = randomBytes(12).toString("hex");
		const scan: PendingScan = { scanId, host, port, keyType: key.keyType, fingerprint: key.fingerprint, key, expires: now + SCAN_TTL_MS };
		this.scans.set(scanId, scan);
		return { scanId, host, port, keyType: key.keyType, fingerprint: key.fingerprint };
	}

	/** Adds a host after the user confirmed the scanned fingerprint. Writes files, then registers it with the live portal. */
	async addHost(input: { scanId: string; name: string; user: string; confirmFingerprint: string }): Promise<StoredHost & { warning?: string }> {
		const scan = this.scans.get(input.scanId);
		const now = (this.opts.now ?? Date.now)();
		if (!scan || scan.expires <= now) throw new PortalConfigError("That scan has expired. Scan the host again.");
		if (input.confirmFingerprint !== scan.fingerprint) throw new PortalConfigError("The fingerprint does not match the scanned key. Nothing was added.");
		const host = validateHost({ name: input.name, host: scan.host, port: scan.port, user: input.user, strictHostKeyChecking: true });
		const hosts = this.loadHosts();
		if (hosts.some((h) => h.name === host.name)) throw new PortalConfigError(`A host named "${host.name}" already exists.`);
		const stored: StoredHost = { ...host, knownHostsLine: knownHostsLine(scan.host, scan.port, scan.key), fingerprint: scan.fingerprint };
		this.scans.delete(scan.scanId);
		const next = [...hosts, stored];
		this.saveHosts(next);
		// The host is saved either way. If the live portal refuses it now, it is still listed in hosts.yaml for its next start.
		try {
			await this.register(stored);
			return { ...stored };
		} catch (error) {
			return { ...stored, warning: error instanceof Error ? error.message : String(error) };
		}
	}

	async removeHost(name: string): Promise<void> {
		const hosts = this.loadHosts();
		if (!hosts.some((h) => h.name === name)) throw new PortalConfigError(`No host named "${name}".`);
		this.saveHosts(hosts.filter((h) => h.name !== name));
		await this.unregister(name);
	}

	/** Logs in with the app key (BatchMode, pinned host key). Returns the remote output or throws the ssh error. */
	async test(name: string): Promise<string> {
		const host = this.loadHosts().find((h) => h.name === name);
		if (!host) throw new PortalConfigError(`No host named "${name}".`);
		if (!this.keyPresent()) throw new PortalConfigError("Create the portal key first.");
		return (this.opts.ssh ?? defaultSshTester)(host.host, host.port, host.user, this.files().knownHosts, this.files().privateKey);
	}

	/** Makes the host usable now, without restarting the portal. hosts.yaml is read only at portal startup. */
	private async register(h: StoredHost): Promise<void> {
		await this.callPortal("hosts", { action: "register", name: h.name, host: h.host, user: h.user, port: h.port, key_path: `${PORTAL_SSH_DIR_IN_CONTAINER}/id_ed25519` });
	}

	private async unregister(name: string): Promise<void> {
		await this.callPortal("hosts", { action: "remove", name });
	}

	private async callPortal(tool: string, args: Record<string, unknown>): Promise<void> {
		if (!this.opts.caller) return;
		const reply = await this.opts.caller(tool, args);
		if (reply.isError) throw new PortalConfigError(`portal ${tool} failed: ${reply.text}`);
	}

	/** Drops every pending scan (tests and shutdown). */
	clearScans(): void {
		this.scans.clear();
	}
}
