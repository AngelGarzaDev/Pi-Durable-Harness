// Bundling a branch from a checkout on a remote SSH host, for github_push (src/git/git-push.ts).
//
// Tests often run on remote hosts over SSH, so the commits to push may exist only in a checkout there. This
// module asks the in-app SSH exec (src/secrets/ssh-exec.ts, via PortalStore) to run the same neutralised
// `git bundle create` the runner runs (runner/git-bundle.ts) in a login shell, and returns the bundle bytes
// base64-decoded from the command's stdout. That exec path allows the full 64MB cap here (far above
// ssh-exec's 512KB chat cap): a full-history bundle of this repo measured ~4MB, so base64 over that channel
// is fine; a hard cap keeps a pathological repo from turning into a giant text result. Nothing secret
// travels this way: the bundle is made on the host, comes back to the app, and the app still pushes with its
// own token after approval — the remote host needs no credential.

export const MAX_REMOTE_BUNDLE_BYTES = 64 * 1024 * 1024;
// The most stdout bytes a bundle fetch may collect: base64 of the 64MB cap plus GNU base64's 76-column line
// breaks (and slack). 96MiB covers 67,108,864 bytes -> ~90.7MB on the wire with margin.
export const MAX_REMOTE_BUNDLE_OUTPUT_BYTES = 96 * 1024 * 1024;
// The portal host names admin.py accepts (NAME_RE there, and src/secrets/portal-keys.ts).
export const SSH_HOST_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
// How long the remote bundle command may run, seconds. The app-side MCP call waits a little longer (see harness.ts).
export const REMOTE_BUNDLE_TIMEOUT_S = 240;
// Start marker printed by bundleCommandFor immediately before the base64 payload. The bundle exec runs in a
// login shell (harness.ts keeps login:true for the user's PATH), so anything ~/.bash_profile prints lands on
// stdout ahead of the payload. parseBundleResult discards everything up to the LAST marker line and parses
// only what follows it; without the marker it fails closed (see parseBundleResult). The underscores keep the
// marker outside the base64 alphabet, so a stray copy in banner text cannot pass as payload.
export const BUNDLE_START_MARKER = "__PDW_REMOTE_BUNDLE_START_7Q9X__";

export type RemoteSource = { host: string; path: string };

export type RemoteExecCall = (host: string, command: string, timeoutS: number) => Promise<{ isError: boolean; text: string }>;

// Both halves or neither, a portal host name, and an absolute (or ~) path with no control characters.
// The path is shell-quoted before use, so spaces and quotes are fine; only newlines etc. are refused outright.
export function checkRemoteSource(host: string, path: string): { ok: true; source: RemoteSource } | { ok: false; error: string } {
	if (!host && !path) return { ok: false, error: "Pass host and remotePath together to push from a remote SSH checkout." };
	if (!host) return { ok: false, error: "remotePath was given without host: pass host and remotePath together to push from a remote SSH checkout." };
	if (!path) return { ok: false, error: "host was given without remotePath: pass host and remotePath together to push from a remote SSH checkout." };
	if (!SSH_HOST_RE.test(host)) return { ok: false, error: `"${host}" is not a portal host name. Use the host's name from Remote access (without the ssh- prefix).` };
	if (path.length > 500 || /[\u0000-\u001f\u007f]/.test(path)) return { ok: false, error: "remotePath is too long or contains control characters." };
	if (path !== "~" && !path.startsWith("/") && !path.startsWith("~/")) {
		return { ok: false, error: `remotePath must be an absolute path on ${host} (or start with ~/), got "${path}".` };
	}
	return { ok: true, source: { host, path } };
}

// POSIX single-quoting: everything between the quotes is literal, an embedded quote ends it, escapes, reopens.
export function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

// The checkout path as a shell word. A leading ~ must stay unquoted to expand, so it becomes "$HOME" plus the quoted rest.
export function remotePathArg(path: string): string {
	if (path === "~") return `"$HOME"`;
	if (path.startsWith("~/")) return `"$HOME"${shellQuote(path.slice(1))}`;
	return shellQuote(path);
}

// One remote command: refuse a .git that is a file or symlink (the runner's BUG-03 rule — the bundle must come from
// this checkout, not a gitdir pointer elsewhere), bundle the branch to a temp file with the runner's neutralised
// git config, print the start marker then the bundle base64, and always clean up. The exit code is the
// git/marker/base64 chain's, captured before rm. The marker is printed only on the success path, immediately
// before base64, so profile banner printed by the login shell stays ahead of it and is discarded by the parser.
export function bundleCommandFor(path: string, branch: string): string {
	const dir = remotePathArg(path);
	const gitDir = `${dir}/.git`;
	const neutralised = [
		"core.fsmonitor=", "core.hooksPath=/dev/null", "core.sshCommand=", "core.gitProxy=",
		"core.pager=cat", "credential.helper=", "core.askPass=",
	].map((c) => `-c ${c}`).join(" ");
	return `tmp=$(mktemp) && test -d ${gitDir} && test ! -L ${gitDir} && GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 git -C ${dir} ${neutralised} bundle create "$tmp" ${shellQuote(`refs/heads/${branch}`)} && printf '%s\\n' '${BUNDLE_START_MARKER}' && base64 "$tmp"; rc=$?; rm -f "$tmp"; exit $rc`;
}

// The in-app SSH exec answers (for one host, one command) with stdout/stderr/exit code like the old portal
// dict; remoteBundleExec below renders that shape as JSON text so parseBundleResult handles both that and a
// raw stdout reply. The payload is taken only from after the LAST BUNDLE_START_MARKER (emitted by
// bundleCommandFor ahead of the base64), so a chatty login-shell profile banner — even base64-looking lines —
// before the marker is discarded; banner AFTER the marker still fails the strict base64 check, and a missing
// marker fails closed. The caller (git-push.ts) still runs git bundle list-heads/verify over the bytes.
export function parseBundleResult(text: string, isError: boolean, maxBytes: number = MAX_REMOTE_BUNDLE_BYTES): Buffer {
	const fail = (why: string): never => {
		throw new Error(why);
	};
	if (isError) fail(`SSH exec could not run the bundle command on the remote host: ${(text || "unknown error").trim().slice(0, 300)}`);
	let payload = text;
	try {
		const parsed = JSON.parse(text.trim()) as { stdout?: unknown; stderr?: unknown; exit_code?: unknown } | null;
		if (parsed && typeof parsed === "object" && "stdout" in parsed) {
			if (typeof parsed.exit_code === "number" && parsed.exit_code !== 0) {
				const detail = typeof parsed.stderr === "string" && parsed.stderr.trim() ? parsed.stderr.trim().slice(-300) : "the checkout has no real .git directory at that path, or the branch does not exist there";
				fail(`Bundling on the remote host failed (exit ${parsed.exit_code}): ${detail}`);
			}
			payload = typeof parsed.stdout === "string" ? parsed.stdout : "";
		}
	} catch (error) {
		if (error instanceof Error && /^(Bundling|SSH exec)/.test(error.message)) throw error;
		// Not JSON: fall through with the raw text as the payload.
	}
	if (!payload.trim()) fail("The remote host returned no bundle. The checkout may have no real .git directory at that path, or the branch may not exist there.");
	const markerAt = payload.lastIndexOf(BUNDLE_START_MARKER);
	if (markerAt < 0) fail("The remote host returned no bundle start marker, so its output is not trusted as base64 bundle data (a chatty login shell may have printed ahead of the payload).");
	const compact = payload.slice(markerAt + BUNDLE_START_MARKER.length).replace(/\s+/g, "");
	if (!compact) fail("The remote host returned no bundle after the start marker. The checkout may have no real .git directory at that path, or the branch may not exist there.");
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) fail("The remote host returned something that is not base64 bundle data.");
	const bytes = Buffer.from(compact.padEnd(Math.ceil(compact.length / 4) * 4, "="), "base64");
	if (bytes.byteLength > maxBytes) fail(`The bundle is ${bytes.byteLength} bytes, over the ${maxBytes}-byte limit for fetching over SSH. Push this branch from the local workspace instead, or split the work.`);
	return bytes;
}

// One in-app SSH exec result (src/secrets/ssh-exec.ts SshExecResult shape), and the call that runs a command with an
// explicit per-stream output cap (ssh-exec's 512KB chat cap is far too small for a bundle).
export interface BundleExecResult {
	stdout: string;
	stderr: string;
	exitCode: number | null;
	timedOut: boolean;
	truncated: boolean;
}
export type BundleExec = (host: string, command: string, timeoutMs: number, maxOutputBytes: number) => Promise<BundleExecResult>;

// Adapts an in-app SSH exec to fetchRemoteBundle's RemoteExecCall: the exec runs with the bundle output cap,
// and timeout/truncation become a non-zero exit in the JSON reply parseBundleResult already refuses.
export function remoteBundleExec(exec: BundleExec): RemoteExecCall {
	return async (_host, command, timeoutS) => {
		const r = await exec(_host, command, timeoutS * 1000, MAX_REMOTE_BUNDLE_OUTPUT_BYTES);
		if (r.timedOut) {
			return { isError: false, text: JSON.stringify({ stdout: "", stderr: `SSH exec timed out after ${timeoutS}s while bundling.`, exit_code: 124 }) };
		}
		if (r.truncated) {
			return { isError: false, text: JSON.stringify({ stdout: "", stderr: `SSH output exceeded the ${MAX_REMOTE_BUNDLE_OUTPUT_BYTES}-byte cap for bundle fetch.`, exit_code: 1 }) };
		}
		return { isError: false, text: JSON.stringify({ stdout: r.stdout, stderr: r.stderr, exit_code: r.exitCode ?? 1 }) };
	};
}

// Bundles `branch` in the checkout at `path` on the SSH host `host`, via the given exec call.
export async function fetchRemoteBundle(call: RemoteExecCall, host: string, path: string, branch: string): Promise<Buffer> {
	let reply: { isError: boolean; text: string };
	try {
		reply = await call(host, bundleCommandFor(path, branch), REMOTE_BUNDLE_TIMEOUT_S);
	} catch (error) {
		throw new Error(`Could not reach host ${host} over SSH to bundle ${branch}: ${error instanceof Error ? error.message : String(error)}`);
	}
	try {
		return parseBundleResult(reply.text, reply.isError);
	} catch (error) {
		throw new Error(`${error instanceof Error ? error.message : String(error)} (host ${host}, path ${path})`);
	}
}
