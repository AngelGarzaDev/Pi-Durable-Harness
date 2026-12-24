// The egress filter (simplification report Phase 1): the one place that decides what agent traffic may
// reach. It used to run inside the runner on a unix socket; now it is the `egress` container, listening
// on TCP 3128, and the runner only relays its sandbox socket to it (startEgressRelay below).
//
// Rules, unchanged from the in-runner proxy (security audit D2) plus Phase 1 additions:
// - CONNECT only to ports 80 and 443; plain HTTP forwarding only to port 80 (Chrome sends plain GETs
//   through a proxy for http:// pages, and redirects inside Chrome are checked here, not by argv parsing).
// - The filter resolves the host itself and refuses the connection if ANY resolved address is not public
//   (loopback, private, link-local, CGNAT, multicast, reserved, IPv4-mapped, and the special registries
//   in runner/public-ip.ts: 6to4 by its embedded IPv4, Teredo, documentation, benchmarking, ORCHID).
// - It then dials the checked address directly, so a DNS answer cannot change between check and connect.
// - EGRESS_ALLOW_CIDRS is the deliberate exception: addresses inside those ranges are allowed, so LAN
//   access is a list of ranges the owner chooses instead of a whole bridge network (compose.lan.yaml
//   and production's `lan` network are gone). Default: no ranges, public addresses only.
// - One log line per decision (when a logger is supplied; the egress service logs to stdout).
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { BlockList, connect, createServer as createNetServer, isIP, type Socket } from "node:net";
import { lookup } from "node:dns/promises";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isPublicIp } from "./public-ip.js";
import { parseAllowCidrs, type AllowList } from "../shared/egress-allow.js";

// The port the egress service listens on, and the in-sandbox bridge listens on (127.0.0.1 in the sandbox's
// own network namespace).
export const EGRESS_PORT = 3128;
const ALLOWED_PORTS = new Set([80, 443]);
const CONNECT_TIMEOUT_MS = 10_000;
const FORWARD_TIMEOUT_MS = 10_000;
const IDLE_TIMEOUT_MS = 5 * 60_000;

// Every range that is not a public unicast address. Anything not listed here (for example 2606:4700::/32) is public.
const NOT_PUBLIC = new BlockList();
const BLOCKED_V4: [string, number][] = [
	["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
	["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
const BLOCKED_V6: [string, number][] = [
	["::", 128], ["::1", 128], ["64:ff9b::", 96], ["100::", 64], ["2001:db8::", 32],
	["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
];
for (const [a, p] of BLOCKED_V4) NOT_PUBLIC.addSubnet(a, p, "ipv4");
for (const [a, p] of BLOCKED_V6) NOT_PUBLIC.addSubnet(a, p, "ipv6");

// The IPv4 address inside an IPv4-mapped IPv6 address (::ffff:a.b.c.d), or undefined. Node's BlockList matches an IPv4
// address against the IPv6 rules too, so a mapped ::ffff:0:0/96 rule would block every IPv4 address: mapped addresses
// are checked as IPv4 instead. URL normalises the text to hex groups, so the last two groups are the IPv4 address.
export function mappedIPv4(address: string): string | undefined {
	let host: string;
	try {
		host = new URL(`http://[${address}]/`).hostname.slice(1, -1);
	} catch {
		return undefined;
	}
	const m = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
	if (!m) return undefined;
	const n = (parseInt(m[1]!, 16) * 65536 + parseInt(m[2]!, 16)) >>> 0;
	return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

// True only for a literal IP address that is public. A hostname is not an address, so it returns false here;
// callers resolve names first and check every answer. Two layers, both must pass: the BlockList above (the
// container/LAN ranges) and the shared public-IP rules (runner/public-ip.ts) that also refuse the special
// IPv6 registries — 6to4 by its embedded IPv4, Teredo, documentation, benchmarking and ORCHID — which the
// BUG-02 fix added to the browser guard but not to this proxy (simplification report Phase 0).
export function isPublicAddress(address: string): boolean {
	const family = isIP(address);
	if (family === 0) return false;
	if (family === 6) {
		const v4 = mappedIPv4(address);
		if (v4) return isPublicAddress(v4);
	}
	return isPublicIp(address) && !NOT_PUBLIC.check(address, family === 4 ? "ipv4" : "ipv6");
}

// The LAN allowlist parser lives in shared/egress-allow.ts so the app can validate GUI input with
// the identical rules; re-exported here for the egress service entry and the existing tests.
export { parseAllowCidrs };
export type { AllowList };

function inAllowList(address: string, allow: AllowList): boolean {
	const family = isIP(address);
	if (family === 6) {
		const v4 = mappedIPv4(address);
		if (v4) return inAllowList(v4, allow);
	}
	if (family === 4) return allow.v4.check(address, "ipv4");
	if (family === 6) return allow.v6.check(address, "ipv6");
	return false;
}

// Public, or inside an owner-allowed range. Everything else is refused.
export function addressAllowed(address: string, allow?: AllowList): boolean {
	return isPublicAddress(address) || (allow !== undefined && inAllowList(address, allow));
}

// Parses a CONNECT target "host:port" (IPv6 literals in brackets). Returns undefined for anything else.
export function parseConnectTarget(target: string): { host: string; port: number } | undefined {
	const m = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+):(\d{1,5})$/.exec(target);
	if (!m) return undefined;
	const port = Number(m[2]);
	const host = m[1]!.startsWith("[") ? m[1]!.slice(1, -1) : m[1]!;
	if (!ALLOWED_PORTS.has(port)) return undefined;
	return { host, port };
}

// The plain-HTTP target of a proxy request: absolute-form `GET http://host/path` (what curl and Chrome
// send a proxy) or origin-form with a Host header. Port 80 only; anything else (an explicit other port,
// a non-http scheme, no host) is not a plain target this filter will forward.
export function parsePlainTarget(req: { url?: string; headers?: Record<string, string | string[] | undefined> }): { host: string; hostHeader: string; path: string } | undefined {
	const url = req.url ?? "";
	const hostHeaderRaw = req.headers?.host;
	const hostHeader = Array.isArray(hostHeaderRaw) ? hostHeaderRaw[0] : hostHeaderRaw;
	let host: string | undefined;
	let hostHeaderOut: string | undefined;
	let path: string;
	if (/^http:\/\//i.test(url)) {
		let parsed: URL;
		try {
			parsed = new URL(url);
		} catch {
			return undefined;
		}
		if (parsed.port && parsed.port !== "80") return undefined;
		host = parsed.hostname;
		hostHeaderOut = parsed.port ? parsed.host : (hostHeader ?? parsed.host);
		// The Host header must name the same host the filter checked (review of Phase 1): forwarding a
		// spoofed Host to the checked address would route by a vhost whose own name was never checked.
		// Compared case-insensitively, ignoring a trailing dot and an explicit default :80 port.
		if (hostHeader) {
			const norm = (h: string): string | undefined => {
				const m = /^(\[[^\]]+\]|[a-z0-9._-]+)(?::(\d+))?$/i.exec(h.trim());
				if (!m) return undefined;
				const name = m[1]!.startsWith("[") ? m[1]! : m[1]!.replace(/\.$/, "");
				return m[2] && m[2] !== "80" ? `${name.toLowerCase()}:${m[2]}` : name.toLowerCase();
			};
			if (!norm(hostHeader) || norm(hostHeader) !== norm(parsed.host)) return undefined;
		}
		path = `${parsed.pathname}${parsed.search}`;
	} else {
		if (!hostHeader) return undefined;
		const m = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(hostHeader.trim());
		if (!m) return undefined;
		if (m[2] && Number(m[2]) !== 80) return undefined;
		host = m[1]!.startsWith("[") ? m[1]!.slice(1, -1) : m[1]!;
		hostHeaderOut = hostHeader.trim();
		path = url.startsWith("/") ? url : `/${url}`;
	}
	if (!host) return undefined;
	return { host, hostHeader: hostHeaderOut ?? host, path: path || "/" };
}

// The decision for one target: the address to dial, or the HTTP status to refuse with.
export async function decideTarget(host: string, port: number, allow?: AllowList): Promise<{ ok: true; address: string } | { ok: false; status: number; reason: string }> {
	if (!ALLOWED_PORTS.has(port)) return { ok: false, status: 403, reason: "port not allowed" };
	let answers: { address: string }[];
	try {
		answers = await lookup(host, { all: true, verbatim: true });
	} catch {
		return { ok: false, status: 502, reason: "name not found" };
	}
	if (answers.length === 0) return { ok: false, status: 502, reason: "name not found" };
	if (answers.some((a) => !addressAllowed(a.address, allow))) return { ok: false, status: 403, reason: "address is not public" };
	return { ok: true, address: answers[0]!.address };
}

export type EgressOptions = {
	allowCidrs?: string;
	allow?: AllowList;
	allowRef?: AllowListHolder;
	log?: (line: string) => void;
};

function decisionLine(allowed: boolean, what: string, reason: string): string {
	return `${new Date().toISOString()} egress ${allowed ? "allow" : "deny"} ${what} ${reason}`;
}

function refuse(client: Socket, status: number, reason: string): void {
	const text = status === 403 ? "Forbidden" : "Bad Gateway";
	client.end(`HTTP/1.1 ${status} ${text}\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: ${reason.length + 1}\r\n\r\n${reason}\n`);
}

function refuseHttp(res: ServerResponse, status: number, reason: string): void {
	if (res.headersSent) { res.destroy(); return; }
	res.writeHead(status, { "content-type": "text/plain", connection: "close" });
	res.end(`${reason}\n`);
}

async function handleConnect(req: IncomingMessage, client: Socket, head: Buffer, opts: EgressOptions, allow?: AllowList): Promise<void> {
	client.on("error", () => client.destroy());
	const target = parseConnectTarget(req.url ?? "");
	if (!target) {
		opts.log?.(decisionLine(false, req.url ?? "?", "bad CONNECT target"));
		return refuse(client, 403, "only CONNECT host:443 (or :80) is allowed");
	}
	const decided = await decideTarget(target.host, target.port, allow);
	if (!decided.ok) {
		opts.log?.(decisionLine(false, `${target.host}:${target.port}`, decided.reason));
		return refuse(client, decided.status, decided.reason);
	}
	opts.log?.(decisionLine(true, `${target.host}:${target.port}`, "ok"));
	const upstream = connect({ host: decided.address, port: target.port });
	upstream.setTimeout(CONNECT_TIMEOUT_MS, () => upstream.destroy());
	let established = false;
	upstream.once("connect", () => {
		established = true;
		upstream.setTimeout(IDLE_TIMEOUT_MS, () => upstream.destroy());
		client.setTimeout(IDLE_TIMEOUT_MS, () => client.destroy());
		client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
		if (head.length > 0) upstream.write(head);
		upstream.pipe(client);
		client.pipe(upstream);
	});
	// BUG-17: once the tunnel is established (200 sent), an upstream error must tear the tunnel down, not
	// write a fresh HTTP response into a client socket that is already carrying tunneled data.
	upstream.on("error", () => {
		if (established) { client.destroy(); upstream.destroy(); } else refuse(client, 502, "connection failed");
	});
	upstream.on("close", () => client.destroy());
	client.on("close", () => upstream.destroy());
}

// Plain HTTP forwarding (Phase 1): same address checks as CONNECT, on the request target and the Host
// header, port 80 only. The request is re-issued to the checked address with the original Host header.
async function handlePlain(req: IncomingMessage, res: ServerResponse, opts: EgressOptions, allow?: AllowList): Promise<void> {
	const target = parsePlainTarget(req);
	if (!target) {
		opts.log?.(decisionLine(false, req.url ?? "?", "bad plain-HTTP target (port 80 only)"));
		return refuseHttp(res, 403, "only plain HTTP to public host:80 is allowed");
	}
	const decided = await decideTarget(target.host, 80, allow);
	if (!decided.ok) {
		opts.log?.(decisionLine(false, `${target.host}:80`, decided.reason));
		return refuseHttp(res, decided.status, decided.reason);
	}
	opts.log?.(decisionLine(true, `${target.host}:80`, "ok"));
	const headers: Record<string, string | string[]> = {};
	for (const [k, v] of Object.entries(req.headers)) {
		if (v === undefined) continue;
		const lk = k.toLowerCase();
		if (lk === "proxy-connection" || lk === "proxy-authorization") continue;
		headers[k] = v;
	}
	headers.host = target.hostHeader;
	const upstream = httpRequest(
		{ host: decided.address, port: 80, method: req.method ?? "GET", path: target.path, headers },
		(up) => {
			res.writeHead(up.statusCode ?? 502, up.headers);
			up.pipe(res);
			up.on("error", () => res.destroy());
		},
	);
	upstream.setTimeout(FORWARD_TIMEOUT_MS, () => upstream.destroy(new Error("upstream timeout")));
	upstream.on("error", () => refuseHttp(res, 502, "connection failed"));
	req.on("error", () => upstream.destroy());
	req.pipe(upstream);
}

// The filtering proxy server (the egress service). CONNECT for HTTPS, plain forwarding for HTTP port 80.
export function egressServer(opts: EgressOptions = {}): Server {
	const fixedAllow = opts.allow ?? parseAllowCidrs(opts.allowCidrs);
	// allowRef (the GUI file poller's holder in the egress service) is consulted per request so
	// saved ranges take effect without a restart; without it the boot-time list above decides.
	// Established CONNECT tunnels are not severed when ranges shrink; revocation binds new connections.
	const currentAllow = () => (opts.allowRef ? opts.allowRef.current : fixedAllow);
	const server = createServer((req, res) => {
		void handlePlain(req, res, opts, currentAllow());
	});
	server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
		void handleConnect(req, client, head, opts, currentAllow());
	});
	return server;
}

export type AllowListHolder = { current: AllowList | undefined };

// Polls the GUI-written allowlist file (LAN-GUI): when its content changes, re-parse and swap the
// holder the egress server consults per request. An invalid file keeps the last-good ranges, so a
// bad edit (or a partially visible write) can never widen or drop the owner's ranges silently.
// A missing file (GUI never saved) leaves the boot-time env list standing.
export function startAllowFilePoll(opts: {
	path: string;
	holder: AllowListHolder;
	initialContent?: string;
	intervalMs?: number;
	log?: (line: string) => void;
}): { pollOnce: () => void; stop: () => void } {
	let last = opts.initialContent;
	const pollOnce = () => {
		let content: string;
		try {
			content = readFileSync(opts.path, "utf8");
		} catch {
			return;
		}
		if (content === last) return;
		last = content;
		try {
			opts.holder.current = parseAllowCidrs(content);
			opts.log?.("egress allow ranges updated: " + (content.trim() || "(none)"));
		} catch (error) {
			opts.log?.("egress allow file invalid, keeping previous ranges: " + (error instanceof Error ? error.message : String(error)));
		}
	};
	const timer = setInterval(pollOnce, opts.intervalMs ?? 2000);
	timer.unref();
	return { pollOnce, stop: () => clearInterval(timer) };
}

// The runner side (Phase 1): a unix socket that relays bytes to the egress service. The sandbox still
// binds this socket directory and its bridge still speaks to 127.0.0.1:3128 inside the sandbox (the
// sandbox has no network namespace route to egress:3128); the filtering now happens in the egress
// container, across this relay. Dir is created mode 0700; a stale socket is removed.
export function startEgressRelay(dir: string, host: string, port: number): Promise<{ dir: string; close: () => Promise<void> }> {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const socket = join(dir, "proxy.sock");
	rmSync(socket, { force: true });
	const server = createNetServer((client: Socket) => {
		client.on("error", () => client.destroy());
		const upstream = connect({ host, port });
		upstream.on("error", () => client.destroy());
		client.on("close", () => upstream.destroy());
		upstream.on("close", () => client.destroy());
		client.pipe(upstream);
		upstream.pipe(client);
	});
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(socket, () => {
			resolve({ dir, close: () => new Promise<void>((done) => server.close(() => done())) });
		});
	});
}
