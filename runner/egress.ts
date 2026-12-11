// Filtered internet access for sandboxed commands (security audit D2; see runner/sandbox.ts for the wiring).
// A small HTTP proxy listens on a unix socket and accepts only CONNECT to ports 80 and 443. It resolves the host
// itself, refuses the connection if ANY resolved address is not public (loopback, private, link-local, CGNAT,
// multicast, reserved, IPv4-mapped), then dials the checked address directly, so a DNS answer cannot change between
// the check and the connect. The container networks (app, portal, runner, tools) all sit in private ranges, so a
// sandboxed command cannot reach them through the proxy either.
import { createServer, type IncomingMessage, type Server } from "node:http";
import { BlockList, connect, isIP, type Socket } from "node:net";
import { lookup } from "node:dns/promises";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

// The port the in-sandbox bridge listens on (127.0.0.1 inside the sandbox's own network namespace).
export const EGRESS_PORT = 3128;
const ALLOWED_PORTS = new Set([80, 443]);
const CONNECT_TIMEOUT_MS = 10_000;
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
// callers resolve names first and check every answer.
export function isPublicAddress(address: string): boolean {
	const family = isIP(address);
	if (family === 0) return false;
	if (family === 6) {
		const v4 = mappedIPv4(address);
		if (v4) return isPublicAddress(v4);
	}
	return !NOT_PUBLIC.check(address, family === 4 ? "ipv4" : "ipv6");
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

// The decision for one CONNECT target: the address to dial, or the HTTP status to refuse with.
export async function decideTarget(host: string, port: number): Promise<{ ok: true; address: string } | { ok: false; status: number; reason: string }> {
	if (!ALLOWED_PORTS.has(port)) return { ok: false, status: 403, reason: "port not allowed" };
	let answers: { address: string }[];
	try {
		answers = await lookup(host, { all: true, verbatim: true });
	} catch {
		return { ok: false, status: 502, reason: "name not found" };
	}
	if (answers.length === 0) return { ok: false, status: 502, reason: "name not found" };
	if (answers.some((a) => !isPublicAddress(a.address))) return { ok: false, status: 403, reason: "address is not public" };
	return { ok: true, address: answers[0]!.address };
}

function refuse(client: Socket, status: number, reason: string): void {
	const text = status === 403 ? "Forbidden" : "Bad Gateway";
	client.end(`HTTP/1.1 ${status} ${text}\r\nContent-Type: text/plain\r\nConnection: close\r\nContent-Length: ${reason.length + 1}\r\n\r\n${reason}\n`);
}

async function handleConnect(req: IncomingMessage, client: Socket, head: Buffer): Promise<void> {
	client.on("error", () => client.destroy());
	const target = parseConnectTarget(req.url ?? "");
	if (!target) return refuse(client, 403, "only CONNECT host:443 (or :80) is allowed");
	const decided = await decideTarget(target.host, target.port);
	if (!decided.ok) return refuse(client, decided.status, decided.reason);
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

// The proxy server. Plain (non-CONNECT) requests are refused: the sandbox's tools (curl, git, npm) all use CONNECT for HTTPS.
export function egressServer(): Server {
	const server = createServer((_req, res) => {
		res.writeHead(403, { "content-type": "text/plain", connection: "close" });
		res.end("only CONNECT to public https is allowed\n");
	});
	server.on("connect", (req: IncomingMessage, client: Socket, head: Buffer) => {
		void handleConnect(req, client, head);
	});
	return server;
}

// Starts the proxy on <dir>/proxy.sock (dir is created mode 0700; a stale socket is removed). Returns the directory to
// bind into sandboxes and a close function.
export function startEgress(dir: string): Promise<{ dir: string; close: () => Promise<void> }> {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const socket = join(dir, "proxy.sock");
	rmSync(socket, { force: true });
	const server = egressServer();
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(socket, () => {
			resolve({ dir, close: () => new Promise<void>((done) => server.close(() => done())) });
		});
	});
}
