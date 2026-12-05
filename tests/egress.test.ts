// The filtered internet proxy for sandboxed commands (runner/egress.ts): the address rules (unit), and the proxy
// over its unix socket (CONNECT to a private, loopback or wrong-port target is refused). Offline: no DNS for real hosts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { connect, createServer, type Server } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideTarget, isPublicAddress, mappedIPv4, parseConnectTarget, startEgress } from "../runner/egress.js";

test("only public unicast addresses pass", () => {
	for (const a of ["93.184.215.14", "104.20.23.154", "2606:4700:10::6814:179a", "2001:4860::8888", "::ffff:8.8.8.8"]) assert.equal(isPublicAddress(a), true, a);
	for (const a of ["127.0.0.1", "127.9.9.9", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.30", "169.254.169.254", "100.64.0.1", "198.18.0.1", "0.0.0.0", "224.0.0.1", "240.0.0.1", "::1", "::", "fe80::1", "fd00::1", "fc00::5", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:192.168.1.10"]) assert.equal(isPublicAddress(a), false, a);
	assert.equal(isPublicAddress("example.com"), false, "a name is not an address");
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

test("decideTarget refuses a name that resolves to loopback, and a wrong port", async () => {
	assert.deepEqual(await decideTarget("localhost", 443), { ok: false, status: 403, reason: "address is not public" });
	assert.deepEqual(await decideTarget("127.0.0.1", 443), { ok: false, status: 403, reason: "address is not public" });
	assert.deepEqual(await decideTarget("10.0.0.5", 80), { ok: false, status: 403, reason: "address is not public" });
	assert.equal((await decideTarget("example.com", 22)).ok, false);
});

// A fake private service on loopback. The proxy must never connect to it.
async function withService(fn: (port: number, hits: () => number) => Promise<void>): Promise<void> {
	let hits = 0;
	const svc: Server = createServer((s) => {
		hits++;
		s.end("secret\n");
	});
	await new Promise<void>((r) => svc.listen(0, "127.0.0.1", () => r()));
	const port = (svc.address() as { port: number }).port;
	try {
		await fn(port, () => hits);
	} finally {
		await new Promise<void>((r) => svc.close(() => r()));
	}
}

function rawConnect(socket: string, target: string): Promise<string> {
	return new Promise((resolve) => {
		const s = connect(socket);
		let buf = "";
		s.on("connect", () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
		s.on("data", (d) => {
			buf += d.toString();
			if (buf.includes("\r\n\r\n")) {
				s.destroy();
				resolve(buf.split("\r\n")[0]!);
			}
		});
		s.on("error", (e) => resolve(`ERR ${e.message}`));
		s.on("close", () => resolve(`CLOSED ${buf}`));
	});
}

test("the proxy on its unix socket refuses loopback targets and never dials them", async () => {
	const proxy = await startEgress(mkdtempSync(join(tmpdir(), "pdw-egress-test-")));
	try {
		await withService(async (port, hits) => {
			assert.equal(await rawConnect(join(proxy.dir, "proxy.sock"), `127.0.0.1:${port}`), "HTTP/1.1 403 Forbidden");
			assert.equal(await rawConnect(join(proxy.dir, "proxy.sock"), `localhost:${port}`), "HTTP/1.1 403 Forbidden");
			assert.equal(await rawConnect(join(proxy.dir, "proxy.sock"), "example.com:22"), "HTTP/1.1 403 Forbidden");
			assert.equal(await rawConnect(join(proxy.dir, "proxy.sock"), "127.0.0.1:8787"), "HTTP/1.1 403 Forbidden");
			assert.equal(hits(), 0, "the private service was never contacted");
		});
	} finally {
		await proxy.close();
	}
});

test("a plain (non-CONNECT) request through the proxy is refused", async () => {
	const proxy = await startEgress(mkdtempSync(join(tmpdir(), "pdw-egress-test-")));
	try {
		const reply = await new Promise<string>((resolve) => {
			const s = connect(join(proxy.dir, "proxy.sock"));
			let buf = "";
			s.on("connect", () => s.write("GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n"));
			s.on("data", (d) => (buf += d));
			s.on("close", () => resolve(buf));
			s.on("error", () => resolve(buf));
			setTimeout(() => (s.destroy(), resolve(buf)), 3000);
		});
		assert.match(reply, /^HTTP\/1\.1 403 /);
	} finally {
		await proxy.close();
	}
});
