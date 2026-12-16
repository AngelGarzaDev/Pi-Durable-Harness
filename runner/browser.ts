// The browser tool, runner side: runs the pinned agent-browser binary (and its Chrome) for one chat, with no shell.
// The app sends an argv array; this module validates it (command allowlist, forbidden flags, public-address guard on
// navigation URLs), then execFile's the binary in a per-chat HOME so the agent-browser daemon and Chrome profile are
// per chat and survive between that chat's commands. Pure builders/guards are exported for tests (no Chrome needed).
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { join } from "node:path";
import { isPublicIp } from "./public-ip.js";

export { isPublicIp };

export const BROWSER_BIN = process.env.AGENT_BROWSER_BIN ?? "/opt/agent-browser/agent-browser";
export const CHROME_BIN = process.env.CHROME_BIN ?? "/opt/chrome/chrome";
export const BROWSER_TIMEOUT_MS = 60_000;
export const BROWSER_OUTPUT_MAX = 20_000;
export const BROWSER_MAX_ARGS = 24;
export const BROWSER_MAX_ARG_LEN = 8000;
// Where per-chat HOME dirs live (daemon sockets, Chrome profile). On tmpfs in the container (/tmp).
export const BROWSER_HOME_BASE = process.env.AGENT_BROWSER_HOME_BASE ?? "/tmp/agent-browser-home";

// Commands the model may run. Anything that loads credentials, connects to an existing browser, serves a dashboard,
// installs/upgrades, or talks to a model of its own is not here (auth, connect, dashboard, install, upgrade, chat,
// mcp, plugin, flow, webmcp, react, state, stream, inspect are all refused).
export const BROWSER_COMMANDS = [
	"open", "goto", "navigate", "snapshot", "click", "dblclick", "type", "fill", "press", "check", "uncheck",
	"select", "hover", "focus", "scroll", "scrollintoview", "wait", "screenshot", "pdf", "get", "is", "find",
	"back", "forward", "reload", "tab", "close", "eval", "read", "mouse", "drag", "upload", "download", "set",
	"cookies", "storage", "console", "errors", "session", "diff", "vitals", "a11y", "network", "trace", "record",
	"clipboard", "highlight", "pushstate",
] as const;

// Global flags that would bypass the per-chat session, load state or credentials, or change the browser binary.
// A flag may appear as --flag value or --flag=value; both are refused.
export const BROWSER_FORBIDDEN_FLAGS = [
	"--args", "--profile", "--executable-path", "--state", "--auto-connect", "--headers", "--proxy",
	"--restore", "--restore-save", "--restore-check-url", "--restore-check-text", "--restore-check-fn",
	"--init-script", "--extension", "--enable", "--session", "--session-name", "--namespace", "--headed",
	"--ignore-https-errors", "--ca-cert", "--capture", "--config",
] as const;

// Commands whose first positional argument is a URL to navigate to (and so is checked against the address guard).
const URL_COMMANDS = new Set(["open", "goto", "navigate", "read", "pushstate", "download"]);

// Flags that take a separate value argument. The parser below skips a known value flag's value so it is not
// mistaken for the URL, but any later positional that still looks like a URL is checked as well (BUG-02):
// a value flag outside this list can no longer smuggle an unchecked private URL past the guard, because the
// real URL (the first positional the binary opens) and every URL-looking positional are all collected.
const KNOWN_VALUE_FLAGS = new Set([
	"--session", "--profile", "--headers", "--proxy", "--state", "--args", "--executable-path", "--config",
	"--timeout", "--wait-until", "--wait-for", "--viewport", "--device", "--user-agent", "--referer",
	"--storage-state", "--cookies-file", "--color-scheme", "--ca-cert", "--init-script", "--extension",
]);

// Does this string look like a URL or a bare host/IP (i.e. something the browser might navigate to)?
function looksLikeUrl(value: string): boolean {
	if (/^https?:\/\//i.test(value)) return true;
	if (/^localhost(?::\d+)?(?:[/?#]|$)/i.test(value)) return true;
	return /^(\[[0-9a-fA-F:.]+\]|(?:\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#].*)?$/.test(value);
}

// Positional arguments from index `start`, skipping flags. A known value flag consumes the next argument;
// a `--flag=value` consumes only itself; any other bare flag is treated as boolean.
function positionalsFrom(args: string[], start: number): string[] {
	const out: string[] = [];
	let i = start;
	while (i < args.length) {
		const arg = args[i]!;
		if (arg.startsWith("-") && arg !== "-") {
			const flag = arg.split("=")[0]!;
			if (!arg.includes("=") && KNOWN_VALUE_FLAGS.has(flag) && i + 1 < args.length) i += 2;
			else i += 1;
			continue;
		}
		out.push(arg);
		i += 1;
	}
	return out;
}

// The agent-browser session for a chat: conversation ids are numeric, so "chat-<id>" is already safe. Anything else
// is hashed, so a caller cannot smuggle path or flag characters into the session name.
export function sessionForConversation(conversationId: string): string {
	const id = String(conversationId ?? "");
	if (/^[A-Za-z0-9_-]{1,64}$/.test(id)) return `chat-${id}`;
	return `chat-${createHash("sha256").update(id).digest("hex").slice(0, 16)}`;
}

// The argv to run: binary, our session flag, then the model's args verbatim. Never a shell string.
export function buildBrowserArgv(args: string[], session: string, bin: string = BROWSER_BIN): string[] {
	return [bin, "--session", session, ...args];
}

export function capBrowserOutput(text: string): string {
	if (text.length <= BROWSER_OUTPUT_MAX) return text;
	return `${text.slice(0, BROWSER_OUTPUT_MAX)}\n[truncated at ${BROWSER_OUTPUT_MAX} characters]`;
}

export type LookupFn = (hostname: string) => Promise<{ address: string }[]>;
const defaultLookup: LookupFn = async (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

// The address guard for a navigation URL. Returns an error message, or undefined when the URL may be opened.
// Refuses: non-http(s), localhost and single-label / intranet suffixes, private or reserved IP literals, and
// hostnames that resolve to any non-public address. Residual risk (recorded in docs/agents/NOTES.md): the check is on the
// URL the model passes; page links and redirects inside Chrome are not re-checked here.
export async function checkNavigationUrl(rawUrl: string, lookup: LookupFn = defaultLookup): Promise<string | undefined> {
	// A URL with any scheme is parsed as-is (and refused below unless http/https); a bare host gets https.
	const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		return `not a valid URL: ${rawUrl}`;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return `only http and https URLs can be opened: ${rawUrl}`;
	const host = url.hostname.replace(/\.$/, "").toLowerCase();
	if (!host) return `URL has no host: ${rawUrl}`;
	if (host === "localhost" || host.endsWith(".localhost")) return `local addresses cannot be opened: ${rawUrl}`;
	if (/\.(local|lan|internal|home|corp|intranet)$/.test(host)) return `intranet addresses cannot be opened: ${rawUrl}`;
	if (!host.includes(".")) return `single-label hostnames cannot be opened (public sites only): ${rawUrl}`;
	if (isIP(host)) {
		return isPublicIp(host) ? undefined : `non-public IP addresses cannot be opened: ${rawUrl}`;
	}
	let addresses: { address: string }[];
	try {
		addresses = await lookup(host);
	} catch {
		return `cannot resolve the host in ${rawUrl}`;
	}
	if (addresses.length === 0) return `cannot resolve the host in ${rawUrl}`;
	if (addresses.some((a) => !isPublicIp(a.address))) return `the host in ${rawUrl} resolves to a non-public address`;
	return undefined;
}

// Checks an argv array (without the binary). Returns an error message, or undefined when it may run.
export function checkBrowserArgs(args: unknown): string | undefined {
	if (!Array.isArray(args) || args.length === 0) return "browser args must be a non-empty list of strings";
	if (args.length > BROWSER_MAX_ARGS) return `too many browser args (at most ${BROWSER_MAX_ARGS})`;
	if (args.some((a) => typeof a !== "string" || a === "" || a.length > BROWSER_MAX_ARG_LEN || a.includes("\0"))) {
		return "every browser arg must be a non-empty string";
	}
	const list = args as string[];
	const command = list[0]!;
	if (!(BROWSER_COMMANDS as readonly string[]).includes(command)) {
		return `browser command not allowed: ${command}. Allowed: ${BROWSER_COMMANDS.join(", ")}.`;
	}
	for (const arg of list) {
		const flag = arg.startsWith("--") ? arg.split("=")[0]! : "";
		if ((BROWSER_FORBIDDEN_FLAGS as readonly string[]).includes(flag)) {
			return `browser flag not allowed: ${flag} (the runner sets the session, browser and profile itself)`;
		}
	}
	return undefined;
}

// Every URL a command might navigate to, so runBrowser can check each one (BUG-02). The old parser returned
// only the first positional after skipping bare flags, which mistook a flag's value for the URL. Now:
// - a URL command's first positional is a candidate, as is every later positional that looks like a URL;
// - `tab new|goto|open <url>` contributes the positional after the subcommand;
// - `eval` contributes every URL literal, location assignment / window.open target and bare IP literal in
//   its arguments, since eval'd script can navigate.
// Redirects and links followed inside Chrome are not re-checked here; with the browser service proxy
// (Phase 1) they pass the egress filter instead, which is the network-level guard this residual needed.
export function navigationUrls(args: string[]): string[] {
	const out: string[] = [];
	const add = (value: string | undefined) => {
		const v = value?.trim();
		if (v && !out.includes(v)) out.push(v);
	};
	const command = args[0] ?? "";
	if (URL_COMMANDS.has(command)) {
		const pos = positionalsFrom(args, 1);
		add(pos[0]);
		for (const p of pos.slice(1)) if (looksLikeUrl(p)) add(p);
	}
	if (command === "tab") {
		const sub = args[1] ?? "";
		const pos = positionalsFrom(args, 2);
		if (sub === "new" || sub === "goto" || sub === "open") add(pos[0]);
		for (const p of pos) if (looksLikeUrl(p)) add(p);
	}
	if (command === "eval") {
		for (const arg of args.slice(1)) {
			for (const m of arg.matchAll(/https?:\/\/[^\s"'`<>\\)]+/gi)) add(m[0].replace(/[.,;]+$/, ""));
			for (const m of arg.matchAll(/(?:location(?:\.href)?|window\.location(?:\.href)?)\s*=\s*["'`]([^"'`]+)["'`]/gi)) add(m[1]);
			for (const m of arg.matchAll(/(?:window\.open|location\.assign|location\.replace)\s*\(\s*["'`]([^"'`]+)["'`]/gi)) add(m[1]);
			for (const m of arg.matchAll(/\b(?:location(?:\.href)?|window\.location)\s*=\s*(?!\s*["'`])([^\s;"'`]+)/gi)) add(m[1]);
			for (const m of arg.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:[/?#][^\s"'`<>\\)]*)?/g)) {
				const at = m.index ?? 0;
				if (at >= 2 && arg.slice(at - 2, at) === "//") continue; // already collected as part of a scheme URL above
				add(m[0]);
			}
		}
	}
	return out;
}

export type BrowserRunResult = { ok: boolean; output: string; exitCode?: number };

// Runs one agent-browser command. cwd is the per-chat work dir in the browser container (screenshot/pdf paths
// resolve there); the runner maps /workspace/... paths onto it and copies artifacts back (runner/browser-client.ts).
export async function runBrowser(opts: {
	args: string[];
	conversationId: string;
	cwd: string;
	lookup?: LookupFn;
	bin?: string;
	homeBase?: string;
	// Service-set proxy for Chrome (Phase 1: the browser container sets EGRESS_PROXY_URL=http://egress:3128,
	// and browser/server.ts passes it here). Passed to agent-browser as AGENT_BROWSER_PROXY in the child
	// environment — never from the model's args, whose --proxy flag stays forbidden above.
	proxyServer?: string;
}): Promise<BrowserRunResult> {
	const problem = checkBrowserArgs(opts.args);
	if (problem) return { ok: false, output: problem };
	// An explicitly empty proxy is a misconfigured service environment, not "no proxy": refuse rather
	// than launch Chrome unproxied (its own re-resolution/redirects would bypass the egress filter).
	// Omitting the option stays the unit-test seam; the browser service always passes one (browser/server.ts).
	if (opts.proxyServer !== undefined && !opts.proxyServer.trim()) return { ok: false, output: "browser proxy is not configured (empty proxyServer); refusing to launch the browser without the egress proxy" };
	for (const url of navigationUrls(opts.args)) {
		const urlProblem = await checkNavigationUrl(url, opts.lookup);
		if (urlProblem) return { ok: false, output: urlProblem };
	}
	const session = sessionForConversation(opts.conversationId);
	const home = join(opts.homeBase ?? BROWSER_HOME_BASE, session);
	mkdirSync(home, { recursive: true });
	const argv = buildBrowserArgv(opts.args, session, opts.bin ?? BROWSER_BIN);
	const [bin, ...rest] = argv;
	return new Promise((resolve) => {
		execFile(
			bin!,
			rest,
			{
				cwd: opts.cwd,
				timeout: BROWSER_TIMEOUT_MS,
				maxBuffer: 4 * 1024 * 1024,
				env: {
					...process.env,
					AGENT_BROWSER_SESSION: session,
					AGENT_BROWSER_EXECUTABLE_PATH: CHROME_BIN,
					AGENT_BROWSER_NO_VERSION_CHECK: "1",
					HOME: home,
					...(opts.proxyServer ? { AGENT_BROWSER_PROXY: opts.proxyServer, AGENT_BROWSER_PROXY_BYPASS: "" } : {}),
				},
			},
			(error, stdout, stderr) => {
				// B4: a `close` ends the chat's browser session; drop its per-chat HOME (daemon socket + Chrome
				// profile, cookies, storage) so sessions do not accumulate on the browser container's tmpfs.
				if (opts.args[0] === "close") rmSync(home, { recursive: true, force: true });
				const text = capBrowserOutput(`${stdout}${stderr}`);
				if (!error) return resolve({ ok: true, output: text });
				const code = (error as { code?: unknown }).code;
				if (code === "ENOENT") {
					return resolve({ ok: false, output: `the browser is not installed in the browser image (${opts.bin ?? BROWSER_BIN} not found). Rebuild the browser image.` });
				}
				const exitCode = typeof code === "number" ? code : undefined;
				const timedOut = (error as { killed?: boolean }).killed === true;
				resolve({ ok: false, output: capBrowserOutput(`${text}${timedOut ? `\n[timed out after ${BROWSER_TIMEOUT_MS} ms]` : ""}`), exitCode });
			},
		);
	});
}
