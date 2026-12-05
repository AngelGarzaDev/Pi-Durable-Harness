// Remote-machine access (portal-mcp-server). The portal container owns the SSH key, the host pins and the host list
// (deploy/portal/admin.py). This module is the app's client for that admin API: the app does the browser flow, the
// re-authentication gate and the audit log; it never holds the private key or writes SSH files.
// Nothing secret is returned to the browser: status carries the public key and fingerprints only.
import { existsSync, readFileSync } from "node:fs";
import { PortalConfigError } from "./portal-keys.js";

// Same rule as admin.py validate_host / scan: a hostname, an IPv4 address, or an IPv6 literal. Never leading "-".
const SCAN_HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$|^\d{1,3}(\.\d{1,3}){3}$|^[0-9a-f:]+$/i;
const ADMIN_TIMEOUT_MS = 30_000;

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

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export class PortalStore {
	constructor(
		/** Base URL of the portal admin API, e.g. http://portal:8001. Empty = remote access is not configured. */
		private readonly adminUrl: string,
		/** File holding the admin bearer token (a Docker secret). Read per request so a rotated secret is picked up. */
		private readonly tokenFile: string,
		private readonly opts: { fetch?: FetchLike } = {},
	) {}

	get configured(): boolean {
		return this.adminUrl !== "";
	}

	private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
		if (!this.configured) throw new PortalConfigError("Remote access is not configured.");
		const token = existsSync(this.tokenFile) ? readFileSync(this.tokenFile, "utf8").trim() : "";
		if (!token) throw new PortalConfigError("The portal admin token is missing. Create secrets/portal_admin_token.");
		const doFetch = this.opts.fetch ?? fetch;
		let response: Response;
		try {
			response = await doFetch(this.adminUrl + path, {
				method,
				headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
				body: body === undefined ? undefined : JSON.stringify(body),
				signal: AbortSignal.timeout(ADMIN_TIMEOUT_MS),
			});
		} catch {
			throw new PortalConfigError("The portal admin API is not reachable. Check that the portal container is running.");
		}
		const payload = (await response.json().catch(() => ({}))) as { error?: string } & T;
		if (response.status === 401) throw new PortalConfigError("The portal rejected the admin token. Check secrets/portal_admin_token.");
		if (!response.ok) throw new PortalConfigError(typeof payload.error === "string" ? payload.error : "The portal admin API failed.");
		return payload as T;
	}

	/** Public state for the browser. Never throws: an unreachable portal is reported in `error`. */
	async status(connected = false): Promise<PortalStatus> {
		const empty: PortalStatus = { keyPresent: false, fingerprint: "", publicKey: "", hosts: [], connected };
		try {
			return { ...(await this.call<PortalStatus>("GET", "/status")), connected };
		} catch (error) {
			return { ...empty, error: error instanceof Error ? error.message : String(error) };
		}
	}

	/** Creates the portal key. Refuses to replace an existing key unless replace is true (the old key's logins stop working). */
	async keygen(replace: boolean): Promise<PortalStatus> {
		return { ...(await this.call<PortalStatus>("POST", "/keygen", { replace })), connected: false };
	}

	/** Scans a host's SSH key. The fingerprint is for the user to compare with the server before adding it. */
	async scan(hostInput: string, port: number): Promise<Scan> {
		const host = hostInput.trim();
		if (!SCAN_HOST_RE.test(host) || host.startsWith("-")) throw new PortalConfigError("Enter a hostname or IP address.");
		if (!Number.isInteger(port) || port < 1 || port > 65535) throw new PortalConfigError("Port must be 1 to 65535.");
		return this.call<Scan>("POST", "/scan", { host, port });
	}

	/** Adds a host after the user confirmed the scanned fingerprint. The portal pins the key and registers the host. */
	async addHost(input: { scanId: string; name: string; user: string; confirmFingerprint: string }): Promise<AddedHost> {
		return this.call<AddedHost>("POST", "/hosts", input);
	}

	/** Removes a host: its pin, its hosts.yaml entry and its live registration. */
	async removeHost(name: string): Promise<{ warning?: string | null }> {
		return this.call<{ warning?: string | null }>("DELETE", `/hosts/${encodeURIComponent(name)}`);
	}

	/** Logs in with the portal key (BatchMode, pinned host key). Returns the remote output or throws the ssh error. */
	async test(name: string): Promise<string> {
		const reply = await this.call<{ output: string }>("POST", `/test/${encodeURIComponent(name)}`);
		return reply.output;
	}
}
