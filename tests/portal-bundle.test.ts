// The SSH bundle transport for github_push (src/secrets/portal-bundle.ts): command construction, source validation and
// result parsing, against stubbed portal replies. The command itself is exercised for real in git-push.test.ts
// style setups only insofar as git is available; here the exact remote command string is pinned.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BUNDLE_START_MARKER, bundleCommandFor, checkRemoteSource, fetchRemoteBundle, MAX_REMOTE_BUNDLE_OUTPUT_BYTES, parseBundleResult, remoteBundleExec, remotePathArg, shellQuote } from "../src/secrets/portal-bundle.ts";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
// What bundleCommandFor now emits on stdout: the start-marker line, then the base64 payload.
const marked = (payloadB64: string) => `${BUNDLE_START_MARKER}\n${payloadB64}\n`;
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
	assert.match(String((checkRemoteSource("", "/srv/work") as { error: string }).error), /remotePath was given without host/);
	assert.match(String((checkRemoteSource("truenas", "") as { error: string }).error), /host was given without remotePath/);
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
	assert.match(cmd, /^tmp=\$\(mktemp\) && test -d '\/srv\/work'\/\.git && test ! -L '\/srv\/work'\/\.git && /);
	assert.match(cmd, /GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=\/dev\/null GIT_TERMINAL_PROMPT=0 git -C '\/srv\/work' /);
	for (const flag of ["core.fsmonitor=", "core.hooksPath=/dev/null", "core.sshCommand=", "core.gitProxy=", "core.pager=cat", "credential.helper=", "core.askPass="]) {
		assert.ok(cmd.includes(`-c ${flag}`), `missing -c ${flag}`);
	}
	assert.match(cmd, /bundle create "\$tmp" 'refs\/heads\/agent\/c-ssh-push' && printf '%s\\n' '__PDW_REMOTE_BUNDLE_START_7Q9X__' && base64 "\$tmp"; rc=\$\?; rm -f "\$tmp"; exit \$rc$/);
	assert.ok(cmd.includes(`printf '%s\\n' '${BUNDLE_START_MARKER}'`), "marker is emitted immediately before base64");
});

test("bundleCommandFor: a hostile path stays inside one quoted word", () => {
	const cmd = bundleCommandFor("/srv/a'; rm -rf /; echo '", "main");
	assert.ok(cmd.includes(`git -C '/srv/a'\\''; rm -rf /; echo '\\'''`), cmd);
	assert.ok(!cmd.includes(";/") || cmd.includes("'; rm -rf /; echo '") === false, "no unquoted breakout");
});

test("parseBundleResult: the portal's JSON dict with marker + base64 stdout", () => {
	assert.equal(parseBundleResult(dict(marked(b64("bundle-bytes"))), false).toString("utf8"), "bundle-bytes");
});

test("parseBundleResult: chatty login-shell banner before the marker is discarded (bug 7)", () => {
	const payload = b64("bundle-bytes");
	const clean = parseBundleResult(dict(marked(payload)), false);
	// Banner lines ahead of the marker, including one that looks like base64 and a stray earlier
	// marker line: only text after the LAST marker is parsed, so this decodes exactly like clean.
	const chatty = `Welcome to the host!\n${b64("not the bundle")}\n${BUNDLE_START_MARKER}\nsome profile junk\n`;
	assert.deepEqual(parseBundleResult(dict(chatty + marked(payload)), false), clean);
	assert.deepEqual(parseBundleResult(chatty + marked(payload), false), clean, "raw stdout chatty case");
});

test("parseBundleResult: banner after the marker and a missing marker still fail (bug 7)", () => {
	assert.throws(() => parseBundleResult(dict(marked(b64("bundle-bytes")) + "chatty trailing line!\n"), false), /not base64/, "junk after the payload is not trimmed away");
	assert.throws(() => parseBundleResult(dict(b64("bundle-bytes")), false), /no bundle start marker/, "clean base64 without the marker is refused");
	assert.throws(() => parseBundleResult(dict(`banner\n${b64("bundle-bytes")}\n`), false), /no bundle start marker/, "banner + payload without the marker is refused");
});

test("parseBundleResult: wrapped base64 (BSD/macOS style line breaks) is accepted", () => {
	const wrapped = b64("x".repeat(200)).replace(/(.{76})/g, "$1\n");
	assert.equal(parseBundleResult(dict(marked(wrapped)), false).toString("utf8"), "x".repeat(200));
});

test("parseBundleResult: a raw stdout reply (no JSON wrapper) is accepted", () => {
	assert.equal(parseBundleResult(marked(b64("raw-bytes")), false).toString("utf8"), "raw-bytes");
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
	assert.throws(() => parseBundleResult(dict(marked("not!base64!")), false), /not base64/);
	assert.throws(() => parseBundleResult(dict(marked("abcde")), false), /not base64/, "length % 4 === 1 cannot be base64");
});

test("parseBundleResult: over the size cap is refused", () => {
	assert.throws(() => parseBundleResult(dict(marked(b64("0123456789"))), false, 4), /over the 4-byte limit/);
});

test("fetchRemoteBundle: passes host, the bundle command and the timeout to the portal call", async () => {
	const seen: unknown[] = [];
	const bytes = await fetchRemoteBundle(
		async (host, command, timeoutS) => {
			seen.push(host, command, timeoutS);
			return { isError: false, text: dict(marked(b64("payload"))) };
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
	const wrapped = marked(payload.toString("base64").match(/.{1,76}/g)!.join("\n"));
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
