// The runner browser module: argv validation, the public-address guard, and runBrowser with a fake binary.
// No real Chrome or network is used; DNS is injected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	buildBrowserArgv,
	capBrowserOutput,
	checkBrowserArgs,
	checkNavigationUrl,
	isPublicIp,
	navigationUrls,
	runBrowser,
	sessionForConversation,
	type LookupFn,
} from "../runner/browser.ts";
import { browserViaService, planBrowserArgs } from "../runner/browser-client.ts";

const publicLookup: LookupFn = async () => [{ address: "93.184.216.34" }];
const privateLookup: LookupFn = async () => [{ address: "192.168.1.10" }];
const nxLookup: LookupFn = async () => {
	throw new Error("ENOTFOUND");
};

test("checkBrowserArgs: the command must be on the allowlist", () => {
	assert.equal(checkBrowserArgs(["snapshot", "-i"]), undefined);
	assert.equal(checkBrowserArgs(["open", "https://example.com"]), undefined);
	assert.equal(checkBrowserArgs(["click", "@e3"]), undefined);
	assert.match(checkBrowserArgs([]) ?? "", /non-empty/);
	assert.match(checkBrowserArgs("open") ?? "", /non-empty/);
	assert.match(checkBrowserArgs(["auth", "login"]) ?? "", /not allowed/);
	assert.match(checkBrowserArgs(["connect", "1234"]) ?? "", /not allowed/);
	assert.match(checkBrowserArgs(["dashboard"]) ?? "", /not allowed/);
	assert.match(checkBrowserArgs(["state", "save"]) ?? "", /not allowed/);
	assert.match(checkBrowserArgs(["chat"]) ?? "", /not allowed/);
	assert.match(checkBrowserArgs(["open", 42]) ?? "", /non-empty string/);
	assert.match(checkBrowserArgs(["open", ...Array(30).fill("x")]) ?? "", /too many/);
});

test("checkBrowserArgs: flags that bypass the session or load credentials are refused", () => {
	for (const flag of ["--args", "--profile", "--executable-path", "--state", "--auto-connect", "--headers", "--proxy", "--restore", "--init-script", "--session", "--headed"]) {
		assert.match(checkBrowserArgs(["open", "https://example.com", flag, "x"]) ?? "", /not allowed/, flag);
		assert.match(checkBrowserArgs(["open", `${flag}=x`]) ?? "", /not allowed/, `${flag}=x`);
	}
});

test("sessionForConversation: numeric ids are readable, anything else is hashed safe", () => {
	assert.equal(sessionForConversation("42"), "chat-42");
	assert.match(sessionForConversation("../../etc"), /^chat-[a-f0-9]{16}$/);
	assert.match(sessionForConversation("a b;c"), /^chat-[a-f0-9]{16}$/);
	assert.equal(sessionForConversation("42"), sessionForConversation("42"));
});

test("buildBrowserArgv: our session flag comes first, then the model's args verbatim", () => {
	assert.deepEqual(buildBrowserArgv(["snapshot", "-i"], "chat-1", "/bin/x"), ["/bin/x", "--session", "chat-1", "snapshot", "-i"]);
});

test("isPublicIp: private, loopback, link-local, CGNAT and reserved ranges are not public", () => {
	for (const ip of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888"]) assert.equal(isPublicIp(ip), true, ip);
	for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.10", "169.254.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "fe80::1", "fd00::1", "not-an-ip"]) assert.equal(isPublicIp(ip), false, ip);
	assert.equal(isPublicIp("172.32.0.1"), true, "172.32 is public");
	// BUG-02: 6to4 embeds an IPv4 address; documentation/Teredo/ORCHID/benchmarking ranges are not public.
	assert.equal(isPublicIp("2002:0a00:0001::1"), false, "6to4 embedding 10.0.0.1");
	assert.equal(isPublicIp("2002:0808:0808::"), true, "6to4 embedding 8.8.8.8");
	assert.equal(isPublicIp("2001:db8::1"), false, "documentation");
	assert.equal(isPublicIp("2001::1"), false, "Teredo");
	assert.equal(isPublicIp("2001:2::1"), false, "benchmarking");
	assert.equal(isPublicIp("2001:20::1"), false, "ORCHIDv2");
	assert.equal(isPublicIp("198.51.100.7"), false, "TEST-NET-2");
	assert.equal(isPublicIp("203.0.113.7"), false, "TEST-NET-3");
	assert.equal(isPublicIp("192.88.99.7"), false, "6to4 relay");
});

test("navigationUrls (BUG-02): flag values, tab and eval cannot smuggle an unchecked URL", () => {
	// A known value flag's value is skipped, but the real URL is still found.
	assert.deepEqual(navigationUrls(["open", "--viewport", "1280x720", "https://example.com"]), ["https://example.com"]);
	// A known value flag's value is skipped, but the real URL after it is still found and checked.
	assert.deepEqual(navigationUrls(["open", "--device", "https://example.com", "http://192.168.1.1/"]), ["http://192.168.1.1/"]);
	// An unknown value flag cannot hide the opened URL either: every URL-looking positional is collected.
	assert.deepEqual(navigationUrls(["open", "--bogusflag", "https://example.com", "http://192.168.1.1/"]), ["https://example.com", "http://192.168.1.1/"]);
	assert.deepEqual(navigationUrls(["open", "--timeout=5000", "https://example.com"]), ["https://example.com"]);
	assert.deepEqual(navigationUrls(["tab", "new", "http://10.0.0.1/x"]), ["http://10.0.0.1/x"]);
	assert.deepEqual(navigationUrls(["tab", "new", "192.168.1.1"]), ["192.168.1.1"]);
	assert.deepEqual(navigationUrls(["tab", "list"]), []);
	assert.deepEqual(navigationUrls(["eval", "location.href = 'http://192.168.1.1/admin'"]), ["http://192.168.1.1/admin"]);
	assert.deepEqual(navigationUrls(["eval", "window.open('https://10.0.0.5/x')"]), ["https://10.0.0.5/x"]);
	assert.deepEqual(navigationUrls(["eval", "fetch('http://172.16.0.9/api')"]), ["http://172.16.0.9/api"]);
	assert.deepEqual(navigationUrls(["eval", "document.title = 'hi' identifier_192_168" ]), []);
	assert.deepEqual(navigationUrls(["download", "http://192.168.1.1/f.zip", "/workspace/f.zip"]), ["http://192.168.1.1/f.zip"]);
	assert.deepEqual(navigationUrls(["snapshot", "-i"]), []);
});

test("runBrowser (BUG-02): a private URL hidden behind a flag value or in tab/eval never reaches the binary", async (t) => {
	const dir = makeExecDir(t);
	const bin = fakeBin(dir, `console.log("RAN");`);
	assert.match((await runBrowser({ args: ["open", "--device", "https://example.com", "http://192.168.1.1/"], conversationId: "1", cwd: dir, bin, lookup: publicLookup })).output, /non-public/);
	assert.match((await runBrowser({ args: ["tab", "new", "http://10.0.0.1/"], conversationId: "1", cwd: dir, bin, lookup: publicLookup })).output, /non-public/);
	assert.match((await runBrowser({ args: ["eval", "location.href='http://192.168.1.1/x'"], conversationId: "1", cwd: dir, bin, lookup: publicLookup })).output, /non-public/);
	assert.equal((await runBrowser({ args: ["open", "--viewport", "1280x720", "https://example.com"], conversationId: "1", cwd: dir, bin, lookup: publicLookup })).ok, true, "a public URL behind a known value flag still runs");
});

test("checkNavigationUrl: public sites pass, everything local or intranet is refused", async () => {
	assert.equal(await checkNavigationUrl("https://example.com/page", publicLookup), undefined);
	assert.equal(await checkNavigationUrl("example.com", publicLookup), undefined, "a bare host gets https");
	assert.equal(await checkNavigationUrl("https://example.com", privateLookup) !== undefined, true, "a host resolving to a private address is refused");
	assert.match(await checkNavigationUrl("http://localhost:8787/x", publicLookup) ?? "", /local/);
	assert.match(await checkNavigationUrl("http://127.0.0.1/x", publicLookup) ?? "", /non-public/);
	assert.match(await checkNavigationUrl("http://192.168.1.10/x", publicLookup) ?? "", /non-public/);
	assert.match(await checkNavigationUrl("https://host.internal/x", publicLookup) ?? "", /intranet/);
	assert.match(await checkNavigationUrl("https://printer/x", publicLookup) ?? "", /single-label/);
	assert.match(await checkNavigationUrl("ftp://example.com/x", publicLookup) ?? "", /http/);
	assert.match(await checkNavigationUrl("file:///etc/passwd", publicLookup) ?? "", /http/);
	assert.match(await checkNavigationUrl("https://gone.example", nxLookup) ?? "", /cannot resolve/);
});

test("capBrowserOutput: long output is cut with a marker", () => {
	assert.equal(capBrowserOutput("short"), "short");
	assert.match(capBrowserOutput("x".repeat(30_000)), /truncated/);
});

// The fake binary must be executable: /tmp is noexec on some hosts (this sandbox mounts it
// noexec/nosuid/nodev), which made the two runBrowser tests fail on every suite run here.
// Probe the OS temp dir; if a script cannot exec there, fall back to a temp dir under the
// repo (exec-capable on those hosts) and clean it up after the test.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
function makeExecDir(t: { after: (fn: () => void) => void }): string {
	for (const base of [tmpdir(), repoRoot]) {
		const dir = mkdtempSync(join(base, base === repoRoot ? ".tmp-browser-" : "pdw-browser-"));
		const probe = join(dir, "probe");
		writeFileSync(probe, "#!/bin/sh\necho ok\n");
		chmodSync(probe, 0o755);
		try {
			execFileSync(probe);
			t.after(() => rmSync(dir, { recursive: true, force: true }));
			return dir;
		} catch {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	throw new Error("no exec-capable temp dir found");
}

function fakeBin(dir: string, body: string): string {
	const path = join(dir, "fake-agent-browser");
	writeFileSync(path, `#!/usr/bin/env node\n${body}\n`);
	chmodSync(path, 0o755);
	return path;
}

test("runBrowser: runs the fake binary with the session, cwd, HOME and env, and returns its output", async (t) => {
	const dir = makeExecDir(t);
	const bin = fakeBin(dir, `console.log(JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), home: process.env.HOME, session: process.env.AGENT_BROWSER_SESSION, exe: process.env.AGENT_BROWSER_EXECUTABLE_PATH }));`);
	const r = await runBrowser({ args: ["snapshot", "-i"], conversationId: "42", cwd: dir, bin, homeBase: join(dir, "homes") });
	assert.equal(r.ok, true);
	const got = JSON.parse(r.output) as Record<string, unknown>;
	assert.deepEqual(got.argv, ["--session", "chat-42", "snapshot", "-i"]);
	assert.equal(got.cwd, dir);
	assert.match(String(got.home), /chat-42/);
	assert.equal(got.session, "chat-42");
	assert.match(String(got.exe), /chrome/);
});

test("runBrowser (Phase 1): a service-set proxyServer reaches agent-browser as AGENT_BROWSER_PROXY, never from model args", async (t) => {
	const dir = makeExecDir(t);
	const bin = fakeBin(dir, `console.log(JSON.stringify({ argv: process.argv.slice(2), proxy: process.env.AGENT_BROWSER_PROXY, bypass: process.env.AGENT_BROWSER_PROXY_BYPASS }));`);
	const r = await runBrowser({ args: ["open", "https://example.com"], conversationId: "42", cwd: dir, bin, lookup: publicLookup, proxyServer: "http://egress:3128" });
	assert.equal(r.ok, true, r.output);
	const got = JSON.parse(r.output) as Record<string, unknown>;
	assert.equal(got.proxy, "http://egress:3128");
	assert.equal(got.bypass, "", "no proxy bypass: redirects cannot skip the egress filter");
	assert.ok(!(got.argv as string[]).some((a) => a.includes("egress:3128")), "the proxy is not a model-visible argv flag");
});

test("runBrowser (Phase 1 review): an explicitly empty proxyServer refuses instead of launching unproxied", async (t) => {
	const dir = makeExecDir(t);
	const bin = fakeBin(dir, `console.log("LAUNCHED");`);
	const r = await runBrowser({ args: ["snapshot", "-i"], conversationId: "42", cwd: dir, bin, homeBase: join(dir, "homes"), proxyServer: "" });
	assert.equal(r.ok, false);
	assert.match(r.output, /egress proxy/);
	assert.doesNotMatch(r.output, /LAUNCHED/, "the binary never runs");
});

test("runBrowser: a failing command returns ok false with the exit code and output", async (t) => {
	const dir = makeExecDir(t);
	const bin = fakeBin(dir, `console.error("no ref @e9"); process.exit(1);`);
	const r = await runBrowser({ args: ["click", "@e9"], conversationId: "7", cwd: dir, bin });
	assert.equal(r.ok, false);
	assert.equal(r.exitCode, 1);
	assert.match(r.output, /no ref/);
});

test("runBrowser: a missing binary says to rebuild the browser image", async (t) => {
	const dir = makeExecDir(t);
	const r = await runBrowser({ args: ["snapshot"], conversationId: "1", cwd: dir, bin: "/nonexistent/agent-browser" });
	assert.equal(r.ok, false);
	assert.match(r.output, /not installed/);
});

test("runBrowser: refused args and URLs never reach the binary", async (t) => {
	const dir = makeExecDir(t);
	const bin = fakeBin(dir, `console.log("RAN");`);
	assert.match((await runBrowser({ args: ["auth", "login"], conversationId: "1", cwd: dir, bin })).output, /not allowed/);
	assert.match((await runBrowser({ args: ["open", "http://localhost/x"], conversationId: "1", cwd: dir, bin, lookup: publicLookup })).output, /local/);
	assert.match((await runBrowser({ args: ["open", "https://example.com", "--profile", "x"], conversationId: "1", cwd: dir, bin, lookup: publicLookup })).output, /not allowed/);
});

test("runBrowser: close deletes the per-chat HOME", async (t) => {
	const dir = makeExecDir(t);
	const bin = fakeBin(dir, `console.log(JSON.stringify({ home: process.env.HOME }));`);
	const r = await runBrowser({ args: ["close"], conversationId: "99", cwd: dir, bin, homeBase: join(dir, "homes") });
	assert.equal(r.ok, true);
	assert.equal(existsSync(join(dir, "homes", "chat-99")), false, "close removes the chat HOME dir");
});

test("browserViaService: screenshot path is rewritten and artifact bytes land in the chat folder", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-browser-client-"));
	const base = join(dir, "chatfolder");
	mkdirSync(base, { recursive: true });
	let seenBody: any;
	const r = await browserViaService({
		args: ["screenshot", "/workspace/shot.png"], conversationId: "5", baseHost: base,
		browserUrl: "http://browser:7000", browserToken: "tok", isAllowedHostPath: () => true,
		fetchImpl: (async (_u: string, i: RequestInit) => { seenBody = JSON.parse(String(i.body)); return new Response(JSON.stringify({ ok: true, output: "saved", artifacts: [{ path: "shot.png", data: Buffer.from("PNGDATA").toString("base64") }] }), { headers: { "content-type": "application/json" } }); }) as typeof fetch,
	});
	assert.equal(r.ok, true);
	assert.deepEqual(seenBody.args, ["screenshot", "shot.png"]);
	assert.equal(readFileSync(join(base, "shot.png"), "utf8"), "PNGDATA");
	rmSync(dir, { recursive: true, force: true });
});

test("browserViaService (BUG-04): a confined chat's /workspace/<folder>/shot.png lands in the folder, not folder/folder", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-browser-confined-"));
	const base = join(dir, "F"); // baseHost is the chat folder itself, as runner/server passes it
	mkdirSync(base, { recursive: true });
	let seenBody: any;
	const fetchImpl = (async (_u: string, i: RequestInit) => { seenBody = JSON.parse(String(i.body)); return new Response(JSON.stringify({ ok: true, output: "saved", artifacts: [{ path: "shot.png", data: Buffer.from("PNGDATA").toString("base64") }] }), { headers: { "content-type": "application/json" } }); }) as typeof fetch;
	const r = await browserViaService({
		args: ["screenshot", "/workspace/F/shot.png"], conversationId: "5", baseHost: base, virtualBase: "/workspace/F",
		browserUrl: "http://browser:7000", browserToken: "tok", isAllowedHostPath: () => true, fetchImpl,
	});
	assert.equal(r.ok, true);
	assert.deepEqual(seenBody.args, ["screenshot", "shot.png"]);
	assert.equal(readFileSync(join(base, "shot.png"), "utf8"), "PNGDATA", "artifact is in the chat folder");
	assert.equal(existsSync(join(base, "F")), false, "no doubled folder");
	// A path under bare /workspace but outside the confined folder is refused, not joined onto the folder.
	const outside = await browserViaService({
		args: ["screenshot", "/workspace/shot.png"], conversationId: "5", baseHost: base, virtualBase: "/workspace/F",
		browserUrl: "http://browser:7000", browserToken: "tok", isAllowedHostPath: () => true, fetchImpl,
	});
	assert.equal(outside.ok, false);
	assert.match(outside.output, /outside this chat's folder/);
	rmSync(dir, { recursive: true, force: true });
});

test("browserViaService (Phase 0): an artifact through a symlinked directory is not written outside the folder", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-browser-client-"));
	const base = join(dir, "chatfolder");
	const outside = join(dir, "outside");
	mkdirSync(base, { recursive: true });
	mkdirSync(outside, { recursive: true });
	symlinkSync(outside, join(base, "link"));
	const r = await browserViaService({
		args: ["screenshot", "/workspace/link/shot.png"], conversationId: "5", baseHost: base,
		browserUrl: "http://browser:7000", browserToken: "tok", isAllowedHostPath: () => true,
		fetchImpl: (async () => new Response(JSON.stringify({ ok: true, output: "saved", artifacts: [{ path: "link/shot.png", data: Buffer.from("PNG").toString("base64") }] }), { headers: { "content-type": "application/json" } })) as typeof fetch,
	});
	assert.equal(r.ok, true, "the browser command's own output is not hidden by a refused artifact write");
	assert.equal(existsSync(join(outside, "shot.png")), false, "nothing landed through the symlink");
	rmSync(dir, { recursive: true, force: true });
});

test("browserViaService: traversal artifact is skipped and missing token is a clear message", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-browser-client-"));
	const base = join(dir, "chatfolder");
	mkdirSync(base, { recursive: true });
	const r = await browserViaService({
		args: ["screenshot", "/workspace/shot.png"], conversationId: "5", baseHost: base,
		browserUrl: "http://browser:7000", browserToken: "tok", isAllowedHostPath: () => true,
		fetchImpl: (async () => new Response(JSON.stringify({ ok: true, output: "saved", artifacts: [{ path: "../evil.txt", data: Buffer.from("x").toString("base64") }] }), { headers: { "content-type": "application/json" } })) as typeof fetch,
	});
	assert.equal(r.ok, true);
	assert.equal(existsSync(join(dir, "evil.txt")), false);
	const noTok = await browserViaService({ args: ["snapshot"], conversationId: "5", baseHost: base, browserUrl: "http://browser:7000", browserToken: "" });
	assert.match(noTok.output, /browser_token/);
	rmSync(dir, { recursive: true, force: true });
});

test("bug hunt: planBrowserArgs refuses relative paths escaping the work dir, allows plain relatives and URLs", () => {
	const read = () => Buffer.from("x");
	assert.match(planBrowserArgs(["screenshot", "../escape.png"], read, "/base").error ?? "", /must not escape the work directory/, "leading .. refused");
	assert.match(planBrowserArgs(["screenshot", "sub/../../escape.png"], read, "/base").error ?? "", /must not escape the work directory/, "interior .. refused");
	assert.match(planBrowserArgs(["pdf", "--output=../escape.pdf"], read, "/base").error ?? "", /must not escape the work directory/, "--flag=value .. refused");
	assert.deepEqual(planBrowserArgs(["screenshot", "shot.png"], read, "/base"), { args: ["screenshot", "shot.png"], files: [] }, "a plain relative path stays allowed");
	assert.deepEqual(planBrowserArgs(["download", "https://example.com/../f.zip", "f.zip"], read, "/base").args, ["download", "https://example.com/../f.zip", "f.zip"], "a .. inside an http(s) URL is not a filesystem escape");
});
