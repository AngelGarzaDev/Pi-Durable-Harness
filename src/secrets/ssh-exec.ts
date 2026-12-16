// Local SSH executor (Phase 4): the app connects to configured hosts itself with ssh2,
// replacing the portal container's remote_exec. Strict host-key pinning only: a host is
// accepted solely when the SHA256 fingerprint of the key it presents equals the pinned
// fingerprint. Nothing here ever trust-on-first-use connects, and error messages never
// include key material.
import { createHash } from "node:crypto";
import ssh2 from "ssh2";
import type { Client as SshClient, ClientChannel } from "ssh2";
const { Client } = ssh2;
import { fingerprintSha256 } from "./portal-keys.js";

export interface SshHostKey {
	algo: string;
	base64: string;
	fingerprint: string;
}

export interface SshHost {
	host: string;
	port: number;
	user: string;
	/** Pinned host key fingerprint ("SHA256:..." as computed by fingerprintSha256). */
	fingerprint: string;
}

export interface SshExecResult {
	stdout: string;
	stderr: string;
	exitCode: number | null;
	timedOut: boolean;
	truncated: boolean;
}

/** Per-stream output cap for runSshExec; excess output is drained and discarded. */
export const SSH_EXEC_MAX_OUTPUT_BYTES = 512 * 1024;

/** Options for runSshExec. login defaults to true (see loginShellCommand); maxOutputBytes overrides the per-stream cap. */
export interface SshExecOptions {
	login?: boolean;
	maxOutputBytes?: number;
}

/**
 * Wraps a command in a login shell, the way the old portal's remote_exec `login: true` did: a non-login SSH
 * exec channel often lacks the user's PATH (nvm/pyenv installs), which silently breaks commands like git.
 * POSIX single-quoting: everything between the quotes is literal, an embedded quote ends it, escapes, reopens.
 */
export function loginShellCommand(command: string): string {
	return `bash -lc '${command.replace(/'/g, `'\\''`)}'`;
}

const GOODBYE_COMMAND = "echo pi-durable-web-ok";

/**
 * Fingerprint of a raw SSH wire-format public key blob. Equivalent to
 * fingerprintSha256 of the `${algo} ${base64}` line for the same blob.
 */
function fingerprintOfBlob(blob: Buffer): string {
	const digest = createHash("sha256").update(blob).digest("base64");
	return `SHA256:${digest.replace(/=+$/, "")}`;
}

/** SHA256 fingerprint from an algorithm name and base64 key body (for legacy known_hosts import). */
export function sha256FingerprintOfKey(algo: string, base64: string): string {
	if (!algo || !base64) throw new Error("sha256FingerprintOfKey requires an algorithm and a base64 key body");
	return fingerprintSha256(`${algo} ${base64}`);
}

/**
 * Algorithm name from a raw host key blob: SSH wire format starts with a
 * uint32be-length-prefixed string holding the algorithm (ssh2's kex parses the
 * same field as hostPubKeyType before calling hostVerifier). This works at
 * hostVerifier time, which runs before the client's 'handshake' event (that
 * event only fires after a successful verify, and its serverHostKey is the
 * negotiated name, e.g. rsa-sha2-256 for an ssh-rsa blob).
 */
function algoOfBlob(blob: Buffer): string {
	if (blob.length < 4) throw new Error("malformed SSH host key blob");
	const len = blob.readUInt32BE(0);
	if (len <= 0 || 4 + len > blob.length) throw new Error("malformed SSH host key blob");
	return blob.subarray(4, 4 + len).toString("utf8");
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function destroyClient(client: SshClient): void {
	try {
		client.destroy();
	} catch {
		// already gone
	}
}

/**
 * Captures the host key a server presents, without authenticating and without ever
 * trusting it: hostVerifier records the blob and always verify(false). The
 * connection therefore dies during the handshake; the captured key is returned.
 */
export async function scanHostKey(host: string, port: number, timeoutMs = 15_000): Promise<SshHostKey> {
	const client = new Client();
	let captured: Buffer | null = null;
	let handshakeAlgo: string | undefined;
	try {
		const blob = await new Promise<Buffer>((resolve, reject) => {
			let settled = false;
			const settle = (action: () => void) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				action();
			};
			const timer = setTimeout(() => {
				settle(() => reject(new Error(`SSH host key scan timed out after ${timeoutMs}ms for ${host}:${port}`)));
			}, timeoutMs);
			const done = (blob: Buffer) => settle(() => resolve(blob));
			const fail = (message: string) => settle(() => reject(new Error(message)));
			client.on("handshake", (info) => {
				handshakeAlgo = info.serverHostKey;
			});
			client.on("error", (error) => {
				if (captured) done(captured);
				else fail(`Could not scan host key for ${host}:${port}: ${errorMessage(error)}`);
			});
			client.on("close", () => {
				if (captured) done(captured);
				else fail(`Connection closed while scanning host key for ${host}:${port}`);
			});
			try {
				client.connect({
					host,
					port,
					// ssh2 requires a username to even start; the scan never authenticates
					// (hostVerifier always verify(false)), so this value is never used.
					username: "scan",
					readyTimeout: timeoutMs,
					hostVerifier: (key: Buffer, verify: (accept: boolean) => void) => {
						captured = Buffer.from(key);
						// Resolve before verify(false) tears the handshake down and
						// surfaces as a client 'error'.
						done(captured);
						verify(false);
					},
				});
			} catch (error) {
				fail(`Could not scan host key for ${host}:${port}: ${errorMessage(error)}`);
			}
		});
		let algo: string;
		try {
			algo = algoOfBlob(blob);
		} catch (error) {
			if (!handshakeAlgo) throw error;
			algo = handshakeAlgo;
		}
		const base64 = blob.toString("base64");
		return { algo, base64, fingerprint: sha256FingerprintOfKey(algo, base64) };
	} finally {
		destroyClient(client);
	}
}

/** Connects with strict fingerprint pinning. Caller owns the client and must destroy it. */
async function connectStrict(host: SshHost, privateKeyPem: string, readyTimeoutMs: number): Promise<SshClient> {
	const expected = host.fingerprint.trim();
	let presented: string | null = null;
	let hostKeyRejected = false;
	const client = new Client();
	try {
		await new Promise<void>((resolve, reject) => {
			let settled = false;
			const fail = (error: Error) => {
				if (settled) return;
				settled = true;
				reject(error);
			};
			client.on("error", (error) => {
				if (hostKeyRejected) {
					// Never put either fingerprint in the message: the presented one is server-controlled and
					// neither value helps the user (the scan dialog shows the presented key out-of-band).
					fail(new Error(`fingerprint mismatch for ${host.host}:${host.port} (the host key does not match the pinned fingerprint)`));
				} else {
					fail(new Error(`SSH connection to ${host.user}@${host.host}:${host.port} failed: ${errorMessage(error)}`));
				}
			});
			client.on("ready", () => {
				if (settled) return;
				settled = true;
				resolve();
			});
			try {
				client.connect({
					host: host.host,
					port: host.port,
					username: host.user,
					privateKey: privateKeyPem,
					readyTimeout: readyTimeoutMs,
					// No hostHash is set, so ssh2 passes the raw key blob (not a hash):
					// compare SHA256 of the blob directly against the pin.
					hostVerifier: (key: Buffer, verify: (accept: boolean) => void) => {
						presented = fingerprintOfBlob(Buffer.from(key));
						hostKeyRejected = presented !== expected;
						verify(!hostKeyRejected);
					},
				});
			} catch (error) {
				fail(new Error(`SSH connection to ${host.user}@${host.host}:${host.port} failed: ${errorMessage(error)}`));
			}
		});
	} catch (error) {
		destroyClient(client);
		throw error;
	}
	// Errors after 'ready' are handled by the exec stream/close paths; the listener
	// above stays attached (settled) so a late 'error' cannot crash the process.
	return client;
}

/** Runs one command on an already-connected client, collecting capped output. */
async function execOnClient(client: SshClient, command: string, timeoutMs: number, maxOutputBytes: number = SSH_EXEC_MAX_OUTPUT_BYTES): Promise<SshExecResult> {
	return new Promise<SshExecResult>((resolve, reject) => {
		let settled = false;
		let timedOut = false;
		let truncated = false;
		let exitCode: number | null = null;
		let stream: ClientChannel | null = null;
		const stdoutChunks: Buffer[] = [];
		const stderrChunks: Buffer[] = [];
		let stdoutBytes = 0;
		let stderrBytes = 0;

		const push = (chunks: Buffer[], chunk: Buffer, stored: number): number => {
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			if (stored >= maxOutputBytes) {
				truncated = true;
				return stored;
			}
			if (stored + buf.length > maxOutputBytes) {
				chunks.push(buf.subarray(0, maxOutputBytes - stored));
				truncated = true;
				return maxOutputBytes;
			}
			chunks.push(buf);
			return stored + buf.length;
		};
		const result = (): SshExecResult => ({
			stdout: Buffer.concat(stdoutChunks).toString("utf8"),
			stderr: Buffer.concat(stderrChunks).toString("utf8"),
			exitCode,
			timedOut,
			truncated,
		});
		const finish = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result());
		};
		const fail = (error: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(error);
		};
		const timer = setTimeout(() => {
			timedOut = true;
			try {
				stream?.destroy();
			} catch {}
			destroyClient(client);
			finish();
		}, timeoutMs);

		try {
			client.exec(command, (error: Error | undefined, chan: ClientChannel) => {
				if (error) {
					fail(new Error(`SSH exec failed: ${errorMessage(error)}`));
					return;
				}
				stream = chan;
				if (settled) {
					try {
						chan.destroy();
					} catch {}
					return;
				}
				chan.on("data", (chunk: Buffer) => {
					stdoutBytes = push(stdoutChunks, chunk, stdoutBytes);
				});
				chan.stderr.on("data", (chunk: Buffer) => {
					stderrBytes = push(stderrChunks, chunk, stderrBytes);
				});
				chan.on("exit", (code: number | undefined) => {
					if (typeof code === "number") exitCode = code;
				});
				chan.on("close", (code?: number) => {
					if (typeof code === "number") exitCode = code;
					finish();
				});
				chan.on("error", (streamError: Error) => {
					fail(new Error(`SSH exec failed: ${errorMessage(streamError)}`));
				});
				chan.stderr.on("error", (streamError: Error) => {
					fail(new Error(`SSH exec failed: ${errorMessage(streamError)}`));
				});
				try {
					chan.end();
				} catch {}
			});
		} catch (error) {
			fail(new Error(`SSH exec failed: ${errorMessage(error)}`));
		}
	});
}

/**
 * Verifies login to a pinned host the way the old portal admin test did: strict
 * host key, then `echo pi-durable-web-ok` must exit 0. Without timeoutMs the
 * connect ('ready') timeout is 8000ms and the exec timeout 10000ms; an explicit
 * timeoutMs applies to both phases.
 */
export async function testSshConnection(host: SshHost, privateKeyPem: string, timeoutMs?: number): Promise<void> {
	const client = await connectStrict(host, privateKeyPem, timeoutMs ?? 8_000);
	try {
		const result = await execOnClient(client, loginShellCommand(GOODBYE_COMMAND), timeoutMs ?? 10_000);
		if (result.timedOut) {
			throw new Error(`SSH connection test to ${host.user}@${host.host}:${host.port} timed out`);
		}
		if (result.exitCode !== 0) {
			const detail = result.stderr.trim();
			throw new Error(
				`SSH connection test to ${host.user}@${host.host}:${host.port} failed: test command exited with code ${result.exitCode}` +
					(detail ? `: ${detail.slice(0, 200)}` : ""),
			);
		}
	} finally {
		destroyClient(client);
	}
}

/**
 * Runs a command on a pinned host and collects its output (512KiB cap per stream unless overridden).
 * The command runs in a login shell by default (`bash -lc '...'`), like the old portal's login:true —
 * pass { login: false } only for a command that must reach the host byte-for-byte. Default timeout
 * 60000ms, mirroring the old portal MCP call timeout; the connect readyTimeout is that budget clamped
 * between 2000ms and 15000ms, so a tiny exec timeout cannot starve the handshake. On timeout the channel and connection are destroyed and the partial output
 * resolves with timedOut set.
 */
export async function runSshExec(host: SshHost, privateKeyPem: string, command: string, timeoutMs = 60_000, options?: SshExecOptions): Promise<SshExecResult> {
	const readyTimeout = Math.min(Math.max(timeoutMs, 2_000), 15_000);
	const login = options?.login ?? true;
	const maxOutputBytes = options?.maxOutputBytes ?? SSH_EXEC_MAX_OUTPUT_BYTES;
	const client = await connectStrict(host, privateKeyPem, readyTimeout);
	try {
		return await execOnClient(client, login ? loginShellCommand(command) : command, timeoutMs, maxOutputBytes);
	} finally {
		destroyClient(client);
	}
}
