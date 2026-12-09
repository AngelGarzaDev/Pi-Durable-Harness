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
const URL_COMMANDS = new Set(["open", "goto", "navigate", "read", "pushstate"]);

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

// Is this IP address a public one (not loopback, private, link-local, CGNAT, reserved or multicast)?
export function isPublicIp(ip: string): boolean {
	if (!isIP(ip)) return false;
	if (ip.includes(":")) {
		// IPv6: only the global unicast range 2000::/3 is public here.
		const head = ip.toLowerCase().split(":")[0] ?? "";
		const first = parseInt(head || "0", 16);
		return (first & 0xe000) === 0x2000;
	}
	const parts = ip.split(".").map((p) => Number(p));
	if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
	const [a, b] = parts as [number, number, number, number];
	if (a === 10 || a === 127 || a === 0) return false;
	if (a === 172 && b >= 16 && b <= 31) return false;
	if (a === 192 && b === 168) return false;
	if (a === 169 && b === 254) return false; // link-local
	if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
	if (a === 192 && b === 0) return false; // IETF reserved
	if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
	if (a >= 224) return false; // multicast + reserved
	if (a === 240) return false;
	return true;
}

export type LookupFn = (hostname: string) => Promise<{ address: string }[]>;
const defaultLookup: LookupFn = async (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

// The address guard for a navigation URL. Returns an error message, or undefined when the URL may be opened.
// Refuses: non-http(s), localhost and single-label / intranet suffixes, private or reserved IP literals, and
// hostnames that resolve to any non-public address. Residual risk (recorded in docs/NOTES.md): the check is on the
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

// The URL a navigation command would open, if there is one (its first positional argument).
function navigationUrl(args: string[]): string | undefined {
	if (!URL_COMMANDS.has(args[0]!)) return undefined;
	for (const arg of args.slice(1)) {
		if (!arg.startsWith("-")) return arg;
		if (!arg.includes("=")) continue; // a flag with a separate value: its value is not the URL
	}
	return undefined;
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
}): Promise<BrowserRunResult> {
	const problem = checkBrowserArgs(opts.args);
	if (problem) return { ok: false, output: problem };
	const url = navigationUrl(opts.args);
	if (url !== undefined) {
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
