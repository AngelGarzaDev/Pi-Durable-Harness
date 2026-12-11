// The SSH bundle transport for git_push (src/portal-bundle.ts): command construction, source validation and
// result parsing, against stubbed portal replies. The command itself is exercised for real in git-push.test.ts
// style setups only insofar as git is available; here the exact remote command string is pinned.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bundleCommandFor, checkRemoteSource, fetchRemoteBundle, MAX_REMOTE_BUNDLE_OUTPUT_BYTES, parseBundleResult, remoteBundleExec, remotePathArg, shellQuote } from "../src/portal-bundle.ts";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const dict = (stdout: string, extra: Record<string, unknown> = {}) => JSON.stringify({ host: "truenas", command: "x", stdout, stderr: "", exit_code: 0, elapsed_s: 0.1, ...extra });

test("shellQuote: plain, embedded quote, empty", () => {
	assert.equal(shellQuote("/srv/checkout"), "'/srv/checkout'");
	assert.equal(shellQuote("/srv/a'b"), "'/srv/a'\\''b'");
	assert.equal(shellQuote(""), "''");
});

test("remotePathArg: absolute is quoted, ~ expands via $HOME", () => {
	assert.equal(remotePathArg("/home/piagent/work"), "'/home/piagent/work'");
	assert.equal(remotePathArg("~"), `"$HOME"`);
	assert.equal(remotePathArg("~/work"), `"$HOME"'/work'`);
	assert.equal(remotePathArg("~/a'b"), `"$HOME"'/a'\\''b'`);
});

test("checkRemoteSource: both halves, a portal host name, an absolute path", () => {
	assert.deepEqual(checkRemoteSource("truenas", "/srv/work"), { ok: true, source: { host: "truenas", path: "/srv/work" } });
	assert.equal(checkRemoteSource("htpc-1", "~/work").ok, true);
	assert.equal(checkRemoteSource("", "/srv/work").ok, false);
	assert.match(String((checkRemoteSource("", "/srv/work") as { error: string }).error), /without remotePath/);
	assert.match(String((checkRemoteSource("truenas", "") as { error: string }).error), /without host/);
	assert.equal(checkRemoteSource("TrueNAS", "/srv/work").ok, false, "uppercase is not a portal host name");
	assert.equal(checkRemoteSource("../evil", "/srv/work").ok, false);
	assert.equal(checkRemoteSource("-oProxyCommand=x", "/srv/work").ok, false);
	assert.equal(checkRemoteSource("truenas", "relative/work").ok, false);
	assert.equal(checkRemoteSource("truenas", "work").ok, false);
	assert.equal(checkRemoteSource("truenas", "/srv/work\nrm -rf /").ok, false, "control characters refused");
	assert.equal(checkRemoteSource("truenas", "/srv/" + "x".repeat(600)).ok, false, "too long");
});

test("bundleCommandFor: real .git only, neutralised git config, base64 out, temp always removed", () => {
	const cmd = bundleCommandFor("/srv/work", "agent/c-ssh-push");
	assert.match(cmd, /tmp=\$\(mktemp\) && test -d '\/srv\/work'\/\.git && test ! -L '\/srv\/work'\/\.git && /);
	assert.match(cmd, /GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=\/dev\/null GIT_TERMINAL_PROMPT=0 git -C '\/srv\/work' /);
	for (const flag of ["core.fsmonitor=", "core.hooksPath=/dev/null", "core.sshCommand=", "core.gitProxy=", "core.pager=cat", "credential.helper=", "core.askPass="]) {
		assert.ok(cmd.includes(`-c ${flag}`), `missing -c ${flag}`);
	}
	assert.match(cmd, /bundle create "\$tmp" 'refs\/heads\/agent\/c-ssh-push' && base64 "\$tmp"; rc=\$\?; rm -f "\$tmp"; printf 'PDW-BUNDLE-END\\n'; exit \$rc$/);
});

test("bundleCommandFor: a hostile path stays inside one quoted word", () => {
	const cmd = bundleCommandFor("/srv/a'; rm -rf /; echo '", "main");
	assert.ok(cmd.includes(`git -C '/srv/a'\\''; rm -rf /; echo '\\'''`), cmd);
	assert.ok(!cmd.includes(";/") || cmd.includes("'; rm -rf /; echo '") === false, "no unquoted breakout");
});

test("parseBundleResult: the portal's JSON dict with base64 stdout", () => {
	assert.equal(parseBundleResult(dict(b64("bundle-bytes")), false).toString("utf8"), "bundle-bytes");
});

test("parseBundleResult: wrapped base64 (BSD/macOS style line breaks) is accepted", () => {
	const wrapped = b64("x".repeat(200)).replace(/(.{76})/g, "$1\n");
	assert.equal(parseBundleResult(dict(wrapped), false).toString("utf8"), "x".repeat(200));
});

test("parseBundleResult: login-shell profile noise around the marked base64 is ignored (review #6)", () => {
	const marked = `welcome to the host\nlast login: today\nPDW-BUNDLE-BEGIN\n${b64("bundle-bytes")}\nPDW-BUNDLE-END\nlogout banner\n`;
	assert.equal(parseBundleResult(dict(marked), false).toString("utf8"), "bundle-bytes");
	assert.equal(parseBundleResult(marked, false).toString("utf8"), "bundle-bytes");
});

test("parseBundleResult: a marked reply missing its end marker is refused as truncated", () => {
	const truncated = `PDW-BUNDLE-BEGIN\n${b64("bundle-bytes")}\n`;
	assert.throws(() => parseBundleResult(dict(truncated), false), /truncated/);
});

test("bundleCommandFor: brackets the base64 between the PDW-BUNDLE markers", () => {
	const cmd = bundleCommandFor("/srv/repo", "main");
	assert.match(cmd, /printf 'PDW-BUNDLE-BEGIN/);
	assert.match(cmd, /printf 'PDW-BUNDLE-END/);
});

test("parseBundleResult: a raw stdout reply (no JSON wrapper) is accepted", () => {
	assert.equal(parseBundleResult(b64("raw-bytes"), false).toString("utf8"), "raw-bytes");
});

test("parseBundleResult: non-zero exit in the dict is refused with the remote stderr", () => {
	assert.throws(() => parseBundleResult(dict("", { exit_code: 128, stderr: "fatal: ambiguous argument 'refs/heads/nope'" }), false), /exit 128.*ambiguous argument/);
});

test("parseBundleResult: non-zero exit without stderr explains the likely causes", () => {
	assert.throws(() => parseBundleResult(dict("", { exit_code: 1, stderr: "" }), false), /no real \.git directory/);
});

test("parseBundleResult: an error reply, empty output and non-base64 are refused", () => {
	assert.throws(() => parseBundleResult("portal exploded", true), /could not run the bundle command/);
	assert.throws(() => parseBundleResult(dict(""), false), /returned no bundle/);
	assert.throws(() => parseBundleResult(dict("not!base64!"), false), /not base64/);
	assert.throws(() => parseBundleResult(dict("abcde"), false), /not base64/, "length % 4 === 1 cannot be base64");
});

test("parseBundleResult: over the size cap is refused", () => {
	assert.throws(() => parseBundleResult(dict(b64("0123456789")), false, 4), /over the 4-byte limit/);
});

test("fetchRemoteBundle: passes host, the bundle command and the timeout to the portal call", async () => {
	const seen: unknown[] = [];
	const bytes = await fetchRemoteBundle(
		async (host, command, timeoutS) => {
			seen.push(host, command, timeoutS);
			return { isError: false, text: dict(b64("payload")) };
		},
		"truenas",
		"/srv/work",
		"main",
	);
	assert.equal(bytes.toString("utf8"), "payload");
	assert.equal(seen[0], "truenas");
	assert.match(String(seen[1]), /bundle create "\$tmp" 'refs\/heads\/main'/);
	assert.equal(seen[2], 240);
});

test("fetchRemoteBundle: a portal failure is wrapped with the host and path", async () => {
	await assert.rejects(
		fetchRemoteBundle(async () => ({ isError: true, text: "no such host" }), "truenas", "/srv/work", "main"),
		/\(host truenas, path \/srv\/work\)$/,
	);
	await assert.rejects(
		fetchRemoteBundle(async () => {
			throw new Error("portal is not connected.");
		}, "truenas", "/srv/work", "main"),
		/Could not reach host truenas over SSH.*portal is not connected/,
	);
});

test("remoteBundleExec: a bundle over ssh-exec's 512KB cap arrives whole", async () => {
	const payload = Buffer.alloc(700_000, 3);
	const wrapped = payload.toString("base64").match(/.{1,76}/g)!.join("\n") + "\n";
	let seen: { timeoutMs?: number; maxOutputBytes?: number; command?: string } = {};
	const exec = async (_h: string, command: string, timeoutMs: number, maxOutputBytes: number) => {
		seen = { timeoutMs, maxOutputBytes, command };
		return { stdout: wrapped, stderr: "", exitCode: 0, timedOut: false, truncated: false };
	};
	const bytes = await fetchRemoteBundle(remoteBundleExec(exec), "truenas", "/srv/checkout", "main");
	assert.deepEqual(bytes, payload);
	assert.equal(seen.timeoutMs, 240_000);
	assert.equal(seen.maxOutputBytes, MAX_REMOTE_BUNDLE_OUTPUT_BYTES);
	assert.ok((seen.maxOutputBytes ?? 0) > 512 * 1024);
	assert.match(String(seen.command), /bundle create/);
});

test("remoteBundleExec: truncation and timeout are refused", async () => {
	await assert.rejects(
		fetchRemoteBundle(remoteBundleExec(async () => ({ stdout: "AAAA", stderr: "", exitCode: 0, timedOut: false, truncated: true })), "truenas", "/srv/work", "main"),
		/exceeded the \d+-byte cap/,
	);
	await assert.rejects(
		fetchRemoteBundle(remoteBundleExec(async () => ({ stdout: "", stderr: "", exitCode: null, timedOut: true, truncated: false })), "truenas", "/srv/work", "main"),
		/timed out after 240s/,
	);
});
