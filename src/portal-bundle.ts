// Bundling a branch from a checkout on a remote SSH host, for git_push (src/git-push.ts).
//
// Tests often run on remote hosts over SSH, so the commits to push may exist only in a checkout there. This
// module asks the in-app SSH exec (src/ssh-exec.ts, via PortalStore) to run the same neutralised
// `git bundle create` the runner runs (runner/git-bundle.ts) in a login shell, and returns the bundle bytes
// base64-decoded from the command's stdout. That exec path allows the full 64MB cap here (far above
// ssh-exec's 512KB chat cap): a full-history bundle of this repo measured ~4MB, so base64 over that channel
// is fine; a hard cap keeps a pathological repo from turning into a giant text result. Nothing secret
// travels this way: the bundle is made on the host, comes back to the app, and the app still pushes with its
// own token after approval — the remote host needs no credential.

// Markers bracketing the base64 in bundleCommandFor output (post-merge review #6): the bundle exec
// runs in a login shell, whose profile output would otherwise prepend non-base64 noise to stdout.
// The markers contain characters outside the base64 alphabet, so they cannot occur inside the payload.
export const BUNDLE_BEGIN_MARKER = "PDW-BUNDLE-BEGIN";
export const BUNDLE_END_MARKER = "PDW-BUNDLE-END";
export const MAX_REMOTE_BUNDLE_BYTES = 64 * 1024 * 1024;
// The most stdout bytes a bundle fetch may collect: base64 of the 64MB cap plus GNU base64's 76-column line
// breaks (and slack). 96MiB covers 67,108,864 bytes -> ~90.7MB on the wire with margin.
export const MAX_REMOTE_BUNDLE_OUTPUT_BYTES = 96 * 1024 * 1024;
// The portal host names admin.py accepts (NAME_RE there, and src/portal-keys.ts).
export const SSH_HOST_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
// How long the remote bundle command may run, seconds. The app-side MCP call waits a little longer (see harness.ts).
export const REMOTE_BUNDLE_TIMEOUT_S = 240;

export type RemoteSource = { host: string; path: string };

export type RemoteExecCall = (host: string, command: string, timeoutS: number) => Promise<{ isError: boolean; text: string }>;

// Both halves or neither, a portal host name, and an absolute (or ~) path with no control characters.
// The path is shell-quoted before use, so spaces and quotes are fine; only newlines etc. are refused outright.
export function checkRemoteSource(host: string, path: string): { ok: true; source: RemoteSource } | { ok: false; error: string } {
	if (!host && !path) return { ok: false, error: "Pass host and remotePath together to push from a remote SSH checkout." };
	if (!host) return { ok: false, error: "host was given without remotePath: pass host and remotePath together to push from a remote SSH checkout." };
	if (!path) return { ok: false, error: "remotePath was given without host: pass host and remotePath together to push from a remote SSH checkout." };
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
// git config, print it base64, and always clean up. The exit code is the git/base64 chain's, captured before rm.
export function bundleCommandFor(path: string, branch: string): string {
	const dir = remotePathArg(path);
	const gitDir = `${dir}/.git`;
	const neutralised = [
		"core.fsmonitor=", "core.hooksPath=/dev/null", "core.sshCommand=", "core.gitProxy=",
		"core.pager=cat", "credential.helper=", "core.askPass=",
	].map((c) => `-c ${c}`).join(" ");
	return `printf '${BUNDLE_BEGIN_MARKER}\\n'; tmp=$(mktemp) && test -d ${gitDir} && test ! -L ${gitDir} && GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 git -C ${dir} ${neutralised} bundle create "$tmp" ${shellQuote(`refs/heads/${branch}`)} && base64 "$tmp"; rc=$?; rm -f "$tmp"; printf '${BUNDLE_END_MARKER}\\n'; exit $rc`;
}

// The in-app SSH exec answers (for one host, one command) with stdout/stderr/exit code like the old portal
// dict; remoteBundleExec below renders that shape as JSON text so parseBundleResult handles both that and a
// raw stdout reply. Anything that is not clean base64 of a bundle is refused here, and the caller
// (git-push.ts) still runs git bundle list-heads/verify over the bytes before anything is proposed.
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
	// Login-shell noise (review #6): anything the remote profile printed before the begin marker (or
	// after the end marker) is ignored; only the bracketed base64 segment is decoded.
	const beginAt = payload.indexOf(BUNDLE_BEGIN_MARKER);
	if (beginAt >= 0) {
		const rest = payload.slice(beginAt + BUNDLE_BEGIN_MARKER.length).replace(/^\r?\n/, "");
		const endAt = rest.indexOf(BUNDLE_END_MARKER);
		if (endAt < 0) fail("The remote host's bundle output was truncated: its end marker is missing.");
		payload = rest.slice(0, endAt);
	}
	const compact = payload.replace(/\s+/g, "");
	if (!compact) fail("The remote host returned no bundle. The checkout may have no real .git directory at that path, or the branch may not exist there.");
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) fail("The remote host returned something that is not base64 bundle data.");
	const bytes = Buffer.from(compact.padEnd(Math.ceil(compact.length / 4) * 4, "="), "base64");
	if (bytes.byteLength > maxBytes) fail(`The bundle is ${bytes.byteLength} bytes, over the ${maxBytes}-byte limit for fetching over SSH. Push this branch from the local workspace instead, or split the work.`);
	return bytes;
}

// One in-app SSH exec result (src/ssh-exec.ts SshExecResult shape), and the call that runs a command with an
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
