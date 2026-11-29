// Key, host and known_hosts helpers for the portal-mcp-server container (plan P1).
// Pure functions plus small file writers. The app writes these files into the shared
// `portal-ssh` volume; the portal container reads them. Nothing here talks to the network.
import { generateKeyPairSync, createHash, randomBytes } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";

/** Paths as seen inside the portal container (the volume is mounted at /ssh there). */
export const PORTAL_SSH_DIR_IN_CONTAINER = "/ssh";
export const PORTAL_PRIVATE_KEY_NAME = "id_ed25519";
export const PORTAL_PUBLIC_KEY_NAME = "id_ed25519.pub";
export const PORTAL_KNOWN_HOSTS_NAME = "known_hosts";
export const PORTAL_HOSTS_YAML_NAME = "hosts.yaml";

export class PortalConfigError extends Error {}

export interface PortalKeypair {
	/** PKCS#8 PEM. asyncssh reads this format for ed25519 keys. */
	privatePem: string;
	/** One OpenSSH public key line: "ssh-ed25519 AAAA... comment". */
	publicLine: string;
	/** "SHA256:..." as printed by ssh-keygen -lf. */
	fingerprint: string;
}

export function fingerprintSha256(publicLine: string): string {
	const b64 = publicLine.trim().split(/\s+/)[1];
	if (!b64) throw new PortalConfigError("public key line has no key body");
	const digest = createHash("sha256").update(Buffer.from(b64, "base64")).digest("base64");
	return `SHA256:${digest.replace(/=+$/, "")}`;
}

function sshStr(data: Buffer | string): Buffer {
	const body = Buffer.from(data);
	const len = Buffer.alloc(4);
	len.writeUInt32BE(body.length);
	return Buffer.concat([len, body]);
}

/**
 * Writes an unencrypted ed25519 key in OpenSSH's own format ("openssh-key-v1"), which ssh and asyncssh
 * read. PKCS#8 PEM is NOT accepted by OpenSSH's ssh for ed25519 ("Load key: invalid format").
 */
export function openSshPrivatePem(seed: Buffer, rawPublic: Buffer, comment: string): string {
	if (seed.length !== 32 || rawPublic.length !== 32) throw new PortalConfigError("ed25519 key material has the wrong length");
	const pubBlob = Buffer.concat([sshStr("ssh-ed25519"), sshStr(rawPublic)]);
	const check = randomBytes(4);
	let priv = Buffer.concat([
		check, check,
		sshStr("ssh-ed25519"), sshStr(rawPublic), sshStr(Buffer.concat([seed, rawPublic])), sshStr(comment),
	]);
	// Pad to the 8-byte block size with 1, 2, 3, ...
	const pad = (8 - (priv.length % 8)) % 8;
	priv = Buffer.concat([priv, Buffer.from(Array.from({ length: pad }, (_, i) => i + 1))]);
	const body = Buffer.concat([
		Buffer.from("openssh-key-v1\0"),
		sshStr("none"), sshStr("none"), sshStr(""),
		Buffer.from([0, 0, 0, 1]),
		sshStr(pubBlob),
		sshStr(priv),
	]);
	const b64 = body.toString("base64").match(/.{1,70}/g)?.join("\n") ?? "";
	return `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

/** Builds the OpenSSH wire blob for an ed25519 key: string "ssh-ed25519" + string raw32. */
function ed25519OpenSshLine(rawPublic: Buffer, comment: string): string {
	const name = Buffer.from("ssh-ed25519");
	const u32 = (n: number) => {
		const b = Buffer.alloc(4);
		b.writeUInt32BE(n);
		return b;
	};
	const blob = Buffer.concat([u32(name.length), name, u32(rawPublic.length), rawPublic]);
	return `ssh-ed25519 ${blob.toString("base64")} ${comment}`;
}

export function generatePortalKeypair(comment = "pi-durable-web portal"): PortalKeypair {
	const { privateKey, publicKey } = generateKeyPairSync("ed25519");
	// SPKI DER for ed25519 ends with the 32-byte raw public key.
	const spki = publicKey.export({ type: "spki", format: "der" });
	const raw = spki.subarray(spki.length - 32);
	const jwk = privateKey.export({ format: "jwk" }) as { d?: string };
	if (!jwk.d) throw new PortalConfigError("could not read the ed25519 seed");
	const privatePem = openSshPrivatePem(Buffer.from(jwk.d, "base64url"), raw, comment);
	const publicLine = ed25519OpenSshLine(raw, comment);
	return { privatePem, publicLine, fingerprint: fingerprintSha256(publicLine) };
}

/** Checks that a public key line parses as a real key (throws on garbage). */
export function assertPublicLine(publicLine: string): void {
	const parts = publicLine.trim().split(/\s+/);
	if (parts[0] !== "ssh-ed25519" || !parts[1]) throw new PortalConfigError("not an ssh-ed25519 public key line");
	const blob = Buffer.from(parts[1], "base64");
	const nameLen = blob.length >= 4 ? blob.readUInt32BE(0) : -1;
	if (nameLen !== "ssh-ed25519".length || blob.subarray(4, 4 + nameLen).toString() !== "ssh-ed25519") {
		throw new PortalConfigError("public key blob is not ssh-ed25519");
	}
}

// ── hosts ────────────────────────────────────────────────────────────────

export interface PortalHost {
	/** Name the model uses, e.g. "lab". */
	name: string;
	/** Hostname or IP. */
	host: string;
	port: number;
	/** Remote login user. */
	user: string;
	/** Strict host key checking on by default; the app always pins the scanned key. */
	strictHostKeyChecking: boolean;
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/i;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$|^\d{1,3}(\.\d{1,3}){3}$|^[0-9a-f:]+$/i;

/** Validates user input from the GUI. Returns a normalised copy or throws PortalConfigError. */
export function validateHost(input: Partial<PortalHost>): PortalHost {
	const name = String(input.name ?? "").trim();
	const host = String(input.host ?? "").trim();
	const user = String(input.user ?? "").trim();
	const port = input.port === undefined ? 22 : Number(input.port);
	if (!NAME_RE.test(name)) throw new PortalConfigError("host name: 1-63 chars, lowercase letters, digits, - or _");
	if (!HOST_RE.test(host)) throw new PortalConfigError("host: use a hostname or IP address");
	if (!USER_RE.test(user)) throw new PortalConfigError("user: a valid Unix login name");
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw new PortalConfigError("port: 1-65535");
	return { name, host, port, user, strictHostKeyChecking: input.strictHostKeyChecking !== false };
}

/**
 * Renders hosts.yaml in the shape portal-mcp-server reads: a mapping under `hosts:` keyed by name.
 * Every scalar is JSON-quoted, which is valid YAML, so user text cannot inject keys.
 */
export function renderHostsYaml(hosts: PortalHost[]): string {
	const header = "# Generated by pi-durable-web. Do not edit by hand; use the Portal panel.";
	const lines = [header, "hosts:"];
	const seen = new Set<string>();
	for (const raw of hosts) {
		const h = validateHost(raw);
		if (seen.has(h.name)) throw new PortalConfigError(`duplicate host name: ${h.name}`);
		seen.add(h.name);
		lines.push(`  ${JSON.stringify(h.name)}:`);
		lines.push(`    host: ${JSON.stringify(h.host)}`);
		lines.push(`    port: ${h.port}`);
		lines.push(`    user: ${JSON.stringify(h.user)}`);
		lines.push(`    key: ${JSON.stringify(`${PORTAL_SSH_DIR_IN_CONTAINER}/${PORTAL_PRIVATE_KEY_NAME}`)}`);
		lines.push(`    known_hosts: ${JSON.stringify(`${PORTAL_SSH_DIR_IN_CONTAINER}/${PORTAL_KNOWN_HOSTS_NAME}`)}`);
		lines.push(`    strict_host_key_checking: ${h.strictHostKeyChecking ? "true" : "false"}`);
	}
	if (hosts.length === 0) return `${header}\nhosts: {}\n`;
	return lines.join("\n") + "\n";
}

// ── known_hosts ──────────────────────────────────────────────────────────

export interface ScannedKey {
	keyType: string;
	/** Base64 key body as printed by ssh-keyscan. */
	keyBody: string;
	/** Fingerprint computed from the body, so the GUI can show it for confirmation. */
	fingerprint: string;
}

const KNOWN_KEY_TYPES = ["ssh-ed25519", "ecdsa-sha2-nistp256", "ssh-rsa"];

/**
 * Parses ssh-keyscan output (lines "host keytype base64"). Prefers ed25519, then ecdsa, then rsa.
 * Returns null when nothing usable is found.
 */
export function pickScannedKey(keyscanOutput: string): ScannedKey | null {
	const found: ScannedKey[] = [];
	for (const line of keyscanOutput.split("\n")) {
		const t = line.trim();
		if (!t || t.startsWith("#")) continue;
		const parts = t.split(/\s+/);
		if (parts.length < 3 || !KNOWN_KEY_TYPES.includes(parts[1])) continue;
		found.push({
			keyType: parts[1],
			keyBody: parts[2],
			fingerprint: fingerprintSha256(`${parts[1]} ${parts[2]}`),
		});
	}
	for (const type of KNOWN_KEY_TYPES) {
		const hit = found.find((k) => k.keyType === type);
		if (hit) return hit;
	}
	return null;
}

/** known_hosts line for a host:port, using the same bracket form ssh uses for non-22 ports. */
export function knownHostsLine(host: string, port: number, key: ScannedKey): string {
	const hostPart = port === 22 ? host : `[${host}]:${port}`;
	return `${hostPart} ${key.keyType} ${key.keyBody}`;
}

// ── file writes ──────────────────────────────────────────────────────────

/** Writes a file atomically (temp file then rename) with the given mode. */
export function writeFileAtomic(path: string, data: string, mode: number): void {
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, data, { mode });
	chmodSync(tmp, mode);
	renameSync(tmp, path);
}

export interface PortalFiles {
	dir: string;
	privateKey: string;
	publicKey: string;
	knownHosts: string;
	hostsYaml: string;
}

export function portalFilePaths(dir: string): PortalFiles {
	return {
		dir,
		privateKey: join(dir, PORTAL_PRIVATE_KEY_NAME),
		publicKey: join(dir, PORTAL_PUBLIC_KEY_NAME),
		knownHosts: join(dir, PORTAL_KNOWN_HOSTS_NAME),
		hostsYaml: join(dir, PORTAL_HOSTS_YAML_NAME),
	};
}

/** Writes the key pair into dir: private 0600, public 0644. */
export function writeKeypair(dir: string, kp: PortalKeypair): PortalFiles {
	mkdirSync(dir, { recursive: true, mode: 0o755 });
	const files = portalFilePaths(dir);
	assertPublicLine(kp.publicLine);
	writeFileAtomic(files.privateKey, kp.privatePem, 0o600);
	writeFileAtomic(files.publicKey, `${kp.publicLine}\n`, 0o644);
	return files;
}

/** Writes known_hosts and hosts.yaml. known_hosts is 0644 (public keys only); hosts.yaml 0644. */
export function writeHostFiles(dir: string, hosts: PortalHost[], knownHostLines: string[]): PortalFiles {
	mkdirSync(dir, { recursive: true, mode: 0o755 });
	const files = portalFilePaths(dir);
	writeFileAtomic(files.knownHosts, knownHostLines.join("\n") + (knownHostLines.length ? "\n" : ""), 0o644);
	writeFileAtomic(files.hostsYaml, renderHostsYaml(hosts), 0o644);
	return files;
}
