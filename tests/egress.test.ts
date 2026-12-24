// The filtered egress proxy (runner/egress.ts, the `egress` service since Phase 1): the address rules
// (unit), CONNECT and plain-HTTP decisions over TCP, and the runner's unix-socket relay to it. Offline:
// the success-path origin tests bind ports 80/443 on loopback with EGRESS_ALLOW_CIDRS and skip where
// binding them is not permitted; every refusal is tested without any real network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, createServer, type Server } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	addressAllowed,
	decideTarget,
	egressServer,
	isPublicAddress,
	mappedIPv4,
	parseAllowCidrs,
	parseConnectTarget,
	parsePlainTarget,
	startAllowFilePoll,
	startEgressRelay,
	type EgressOptions,
} from "../runner/egress.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test("only public unicast addresses pass", () => {
	for (const a of ["93.184.215.14", "104.20.23.154", "2606:4700:10::6814:179a", "2001:4860::8888", "::ffff:8.8.8.8"]) assert.equal(isPublicAddress(a), true, a);
	for (const a of ["127.0.0.1", "127.9.9.9", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.30", "169.254.169.254", "100.64.0.1", "198.18.0.1", "0.0.0.0", "224.0.0.1", "240.0.0.1", "::1", "::", "fe80::1", "fd00::1", "fc00::5", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:192.168.1.10"]) assert.equal(isPublicAddress(a), false, a);
	assert.equal(isPublicAddress("example.com"), false, "a name is not an address");
});

test("6to4, Teredo and the special IPv6 registries are refused (Phase 0, shared with the browser guard)", () => {
	// 6to4 2002::/16 embeds an IPv4 in groups 1-2: refused exactly when that IPv4 is not public.
	assert.equal(isPublicAddress("2002:0a00:0001::1"), false, "6to4 embedding 10.0.0.1");
	assert.equal(isPublicAddress("2002:c0a8:0101::"), false, "6to4 embedding 192.168.1.1");
	assert.equal(isPublicAddress("2002:0808:0808::"), true, "6to4 embedding 8.8.8.8");
	for (const a of ["2001::1", "2001:db8::1", "2001:2::1", "2001:10::1", "2001:20::1"]) assert.equal(isPublicAddress(a), false, a);
	for (const a of ["192.0.2.1", "198.51.100.1", "203.0.113.1", "192.88.99.1"]) assert.equal(isPublicAddress(a), false, a);
});

test("EGRESS_ALLOW_CIDRS: only the listed ranges join public addresses, and bad entries fail at parse", async () => {
	const allow = parseAllowCidrs("127.0.0.0/8, 10.20.0.0/16");
	assert.equal(addressAllowed("127.0.0.1", allow), true);
	assert.equal(addressAllowed("10.20.30.40", allow), true);
	assert.equal(addressAllowed("10.21.30.40", allow), false);
	assert.equal(addressAllowed("8.8.8.8", allow), true, "public stays public");
	assert.equal(parseAllowCidrs(""), undefined);
	assert.equal(parseAllowCidrs(undefined), undefined);
	assert.throws(() => parseAllowCidrs("not-a-cidr"), /invalid EGRESS_ALLOW_CIDRS entry/);
	assert.throws(() => parseAllowCidrs("10.0.0.0/99"), /invalid EGRESS_ALLOW_CIDRS entry/);
	assert.deepEqual(await decideTarget("127.0.0.1", 443, allow), { ok: true, address: "127.0.0.1" });
	assert.equal((await decideTarget("127.0.0.1", 443)).ok, false, "no allow list, no loopback");
});

test("LAN-GUI allow file poller: swaps on change, keeps last-good on invalid, empty clears", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-egress-allow-"));
	const path = join(dir, "allow.txt");
	const holder = { current: parseAllowCidrs("10.0.0.0/8") };
	const poll = startAllowFilePoll({ path, holder, intervalMs: 60000 });
	try {
		poll.pollOnce();
		assert.equal(addressAllowed("10.1.2.3", holder.current), true, "missing file leaves boot ranges standing");
		writeFileSync(path, "192.168.0.0/16\n");
		poll.pollOnce();
		assert.equal(addressAllowed("192.168.1.5", holder.current), true, "saved ranges swap in");
		assert.equal(addressAllowed("10.1.2.3", holder.current), false, "previous ranges replaced, not merged");
		writeFileSync(path, "bogus");
		poll.pollOnce();
		assert.equal(addressAllowed("192.168.1.5", holder.current), true, "invalid file keeps last-good ranges");
		writeFileSync(path, "");
		poll.pollOnce();
		assert.equal(holder.current, undefined, "empty file clears to public only");
		assert.equal(addressAllowed("192.168.1.5", holder.current), false);
	} finally {
		poll.stop();
		rmSync(dir, { recursive: true, force: true });
	}
});


test("an IPv4-mapped address is checked as IPv4 (Node matches IPv4 against ::ffff:0:0/96 otherwise)", () => {
	assert.equal(mappedIPv4("::ffff:127.0.0.1"), "127.0.0.1");
	assert.equal(mappedIPv4("::ffff:7f00:1"), "127.0.0.1");
	assert.equal(mappedIPv4("2606:4700::1"), undefined);
});

test("CONNECT targets: host and port only, 80 and 443, IPv6 in brackets", () => {
	assert.deepEqual(parseConnectTarget("example.com:443"), { host: "example.com", port: 443 });
	assert.deepEqual(parseConnectTarget("example.com:80"), { host: "example.com", port: 80 });
	assert.deepEqual(parseConnectTarget("[2606:4700::1]:443"), { host: "2606:4700::1", port: 443 });
	assert.equal(parseConnectTarget("example.com:22"), undefined, "other ports refused");
	assert.equal(parseConnectTarget("example.com"), undefined, "a port is required");
	assert.equal(parseConnectTarget("http://example.com/"), undefined);
	assert.equal(parseConnectTarget("example.com:443/../x"), undefined);
});

test("plain-HTTP targets: absolute-form and Host header, port 80 only", () => {
	assert.deepEqual(parsePlainTarget({ url: "http://example.com/a?b=1", headers: { host: "example.com" } }), { host: "example.com", hostHeader: "example.com", path: "/a?b=1" });
	assert.deepEqual(parsePlainTarget({ url: "/x", headers: { host: "example.com" } }), { host: "example.com", hostHeader: "example.com", path: "/x" });
	assert.equal(parsePlainTarget({ url: "http://example.com:8080/", headers: {} }), undefined, "non-80 absolute-form refused");
	assert.equal(parsePlainTarget({ url: "/", headers: { host: "example.com:22" } }), undefined, "non-80 Host refused");
	assert.equal(parsePlainTarget({ url: "https://example.com/", headers: {} }), undefined);
	assert.equal(parsePlainTarget({ url: "/", headers: {} }), undefined, "no host, no forward");
	// A Host header naming a different host than the absolute URI is refused (it was never checked).
	assert.equal(parsePlainTarget({ url: "http://example.com/", headers: { host: "internal.example" } }), undefined, "Host/URI mismatch refused");
	assert.deepEqual(parsePlainTarget({ url: "http://EXAMPLE.com/", headers: { host: "example.com.:80" } })?.host, "example.com", "case, trailing dot and :80 still match");
});

test("decideTarget refuses a name that resolves to loopback, and a wrong port", async () => {
	assert.deepEqual(await decideTarget("localhost", 443), { ok: false, status: 403, reason: "address is not public" });
	assert.deepEqual(await decideTarget("127.0.0.1", 443), { ok: false, status: 403, reason: "address is not public" });
	assert.deepEqual(await decideTarget("10.0.0.5", 80), { ok: false, status: 403, reason: "address is not public" });
	assert.deepEqual(await decideTarget("2002:0a00:0001::1", 443), { ok: false, status: 403, reason: "address is not public" }, "6to4 embedding a private IPv4");
	assert.deepEqual(await decideTarget("2001::1", 443), { ok: false, status: 403, reason: "address is not public" }, "Teredo");
	assert.equal((await decideTarget("example.com", 22)).ok, false);
});

async function listen(server: Server, port: number): Promise<number> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", () => resolve());
	});
	return (server.address() as { port: number }).port;
}

async function withEgress(opts: EgressOptions, fn: (port: number) => Promise<void>): Promise<void> {
	const srv = egressServer(opts);
	const port = await listen(srv, 0);
	try {
		await fn(port);
	} finally {
		await new Promise<void>((r) => srv.close(() => r()));
	}
}

// A fake private service on loopback. The proxy must never connect to it.
async function withService(fn: (port: number, hits: () => number) => Promise<void>): Promise<void> {
	let hits = 0;
	const svc: Server = createServer((s) => {
		hits++;
		s.end("secret\n");
	});
	const port = await listen(svc, 0);
	try {
		await fn(port, () => hits);
	} finally {
		await new Promise<void>((r) => svc.close(() => r()));
	}
}

function rawRequest(port: number, request: string): Promise<string> {
	return new Promise((resolve) => {
		const s = connect(port, "127.0.0.1");
		let buf = "";
		s.on("connect", () => s.write(request));
		s.on("data", (d) => {
			buf += d.toString();
			if (buf.includes("\r\n\r\n")) {
				s.destroy();
				resolve(buf.split("\r\n")[0]!);
			}
		});
		s.on("error", (e) => resolve(`ERR ${e.message}`));
		s.on("close", () => resolve(`CLOSED ${buf}`));
		setTimeout(() => { s.destroy(); resolve(buf); }, 3000);
	});
}

test("the egress proxy refuses loopback targets and never dials them, and logs the decision", async () => {
	const lines: string[] = [];
	await withEgress({ log: (l) => lines.push(l) }, async (port) => {
		await withService(async (svcPort, hits) => {
			assert.equal(await rawRequest(port, `CONNECT 127.0.0.1:${svcPort} HTTP/1.1\r\nHost: x\r\n\r\n`), "HTTP/1.1 403 Forbidden");
			assert.equal(await rawRequest(port, `CONNECT localhost:${svcPort} HTTP/1.1\r\nHost: x\r\n\r\n`), "HTTP/1.1 403 Forbidden");
			assert.equal(await rawRequest(port, "CONNECT example.com:22 HTTP/1.1\r\nHost: x\r\n\r\n"), "HTTP/1.1 403 Forbidden");
			assert.equal(await rawRequest(port, "CONNECT 127.0.0.1:8787 HTTP/1.1\r\nHost: x\r\n\r\n"), "HTTP/1.1 403 Forbidden");
			assert.equal(hits(), 0, "the private service was never contacted");
		});
	});
	assert.ok(lines.some((l) => l.includes("egress deny 127.0.0.1:") ), `decision logged: ${lines.join("; ")}`);
});

test("plain HTTP through the proxy is refused for private or non-80 targets", async () => {
	await withEgress({}, async (port) => {
		assert.match(await rawRequest(port, "GET http://127.0.0.1/ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n"), /^HTTP\/1\.1 403 /);
		assert.match(await rawRequest(port, "GET http://example.com:8080/ HTTP/1.1\r\nHost: example.com:8080\r\n\r\n"), /^HTTP\/1\.1 403 /);
		assert.match(await rawRequest(port, "GET / HTTP/1.1\r\nHost: 192.168.1.10\r\n\r\n"), /^HTTP\/1\.1 403 /);
	});
});

test("plain HTTP to an allowed loopback origin on port 80 is forwarded (skipped if port 80 is not bindable)", async (t) => {
	const origin = createHttpServer((_req, res) => {
		res.writeHead(200, { "content-type": "text/plain" });
		res.end("hello from origin\n");
	});
	try {
		await listen(origin, 80);
	} catch {
		t.skip("cannot bind port 80 in this environment");
		return;
	}
	try {
		await withEgress({ allowCidrs: "127.0.0.0/8" }, async (port) => {
			const reply = await new Promise<string>((resolve) => {
				const s = connect(port, "127.0.0.1");
				let buf = "";
				s.on("connect", () => s.write("GET http://127.0.0.1/the/path?x=1 HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n"));
				s.on("data", (d) => (buf += d));
				s.on("close", () => resolve(buf));
				s.on("error", () => resolve(buf));
			});
			assert.match(reply, /^HTTP\/1\.1 200 /);
			assert.match(reply, /hello from origin/);
		});
	} finally {
		await new Promise<void>((r) => origin.close(() => r()));
	}
});

test("the runner relay forwards the sandbox socket to the egress service, which still refuses private targets", async () => {
	await withEgress({}, async (port) => {
		const relay2 = await startEgressRelay(mkdtempSync(join(tmpdir(), "pdw-egress-relay-")), "127.0.0.1", port);
		try {
			await withService(async (svcPort, hits) => {
				const reply = await new Promise<string>((resolve) => {
					const s = connect(join(relay2.dir, "proxy.sock"));
					let buf = "";
					s.on("connect", () => s.write(`CONNECT 127.0.0.1:${svcPort} HTTP/1.1\r\nHost: x\r\n\r\n`));
					s.on("data", (d) => {
						buf += d.toString();
						if (buf.includes("\r\n\r\n")) { s.destroy(); resolve(buf.split("\r\n")[0]!); }
					});
					s.on("error", (e) => resolve(`ERR ${e.message}`));
					s.on("close", () => resolve(`CLOSED ${buf}`));
					setTimeout(() => { s.destroy(); resolve(buf); }, 3000);
				});
				assert.equal(reply, "HTTP/1.1 403 Forbidden");
				assert.equal(hits(), 0);
			});
		} finally {
			await relay2.close();
		}
	});
});

test("compose and Dockerfile define the egress service with no secrets and no runner/browser bridge", () => {
	const df = readFileSync(join(root, "Dockerfile"), "utf8");
	assert.match(df, /FROM deps AS egress/);
	assert.match(df, /egress\/server\.ts/);
	for (const file of ["compose.yaml"]) {
		const c = readFileSync(join(root, file), "utf8");
		assert.match(c, /target: egress/, file);
		assert.match(c, /EGRESS_ALLOW_CIDRS/, file);
		assert.match(c, /EGRESS_ALLOW_FILE: \/run\/egress-allow\/allow\.txt/, file + ": app and egress both name the GUI allow file");
		assert.match(c, /"egress-allow:\/run\/egress-allow"/, file + ": app mounts the allow volume");
		assert.match(c, /"egress-allow:\/run\/egress-allow:ro"/, file + ": egress mounts the allow volume read-only");
		assert.match(c, /^  egress-allow: \{\}$/m, file + ": the allow volume is declared");
		assert.match(c, / EGRESS_PROXY_URL: http:\/\/egress:3128/, file + ": browser Chrome goes through egress");
		const runnerBlock = c.slice(c.indexOf("\n  runner:\n"), c.indexOf("\n  browser:\n"));
		assert.match(runnerBlock, /<<: \*runner-common/, file + ": runner uses the shared runner anchor");
		const runnerCommon = c.slice(c.indexOf("x-runner-common:"), c.indexOf("\nservices:"));
		assert.match(runnerCommon, /networks: \[tools, private\]/, file + ": runner on internal networks only");
		assert.doesNotMatch(runnerBlock, /\bengine\b|\blan\b|browser-net/, file);
		const browserBlock = c.slice(c.indexOf("\n  browser:\n"), c.indexOf("\n  egress:\n"));
		assert.match(browserBlock, /networks: \[private\]/, file + ": browser on the private network only");
	}
});
