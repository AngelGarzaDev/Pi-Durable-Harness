// Network for sandboxed commands (security audit D2). The argv rules run everywhere; the real-process tests need
// bubblewrap and skip where it is not installed. A test service on the host's loopback stands in for the other
// containers: a sandboxed command must never reach it, with internet off or on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer, type Server } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxArgv, sandboxArgvForDir, bridgeScript, EGRESS_SANDBOX_DIR } from "../runner/sandbox.js";
import { egressServer, startEgressRelay } from "../runner/egress.js";

const EGRESS = { socketDir: "/tmp/pdw-egress-x", node: process.execPath };

test("every sandboxed command runs in its own network namespace", () => {
	const argv = sandboxArgvForDir("/ws/alpha", "/bin/sh", ["-c", "true"], "bwrap");
	assert.ok(argv.includes("--unshare-net"));
	assert.equal(argv.includes("--ro-bind"), false, "no proxy binds without internet");
	assert.equal(argv.some((a) => a.startsWith("HTTPS_PROXY")), false);
	assert.equal(argv.some((a) => a.startsWith("NODE_USE_ENV_PROXY")), false, "no NODE_USE_ENV_PROXY without internet");
});

test("internet off: no socket and no proxy variables; internet on: the socket dir and the proxy variables only", () => {
	const root = "/ws";
	const off = sandboxArgv(root, { folder: "alpha", orchestrator: false }, "/bin/sh", ["-c", "x"], "bwrap", "/workspace", EGRESS)!;
	assert.equal(off.includes(EGRESS.socketDir), false, "a scope without internet gets no socket bind");
	const on = sandboxArgv(root, { folder: "alpha", orchestrator: false, internet: true }, "/bin/sh", ["-c", "x"], "bwrap", "/workspace", EGRESS)!;
	const i = on.indexOf(EGRESS.socketDir);
	assert.ok(i > 0 && on[i - 1] === "--ro-bind" && on[i + 1] === EGRESS_SANDBOX_DIR, "socket dir bound read-only at the sandbox path");
	assert.ok(on.includes("HTTPS_PROXY") && on.includes("http://127.0.0.1:3128"), "proxy variables set");
	const ni = on.indexOf("NODE_USE_ENV_PROXY");
	assert.ok(ni > 0 && on[ni - 1] === "--setenv" && on[ni + 1] === "1", "NODE_USE_ENV_PROXY=1 set so sandboxed Node fetch honours the proxy vars");
	assert.equal(off.includes("NODE_USE_ENV_PROXY"), false, "a scope without internet gets no NODE_USE_ENV_PROXY");
	assert.ok(on.includes("--unshare-net"), "still no network: only the proxy socket is reachable");
});

test("internet on with no egress setup (no proxy started) falls back to no network", () => {
	const argv = sandboxArgv("/ws", { folder: "alpha", orchestrator: false, internet: true }, "/bin/sh", ["-c", "x"], "bwrap", "/workspace", undefined)!;
	assert.ok(argv.includes("--unshare-net"));
	assert.equal(argv.includes(EGRESS_SANDBOX_DIR), false);
});

test("an orchestrator is sandboxed too (Phase 2): whole-workspace bind, internet only through the egress socket", () => {
	const off = sandboxArgv("/ws", { folder: "alpha", orchestrator: true }, "/bin/sh", ["-c", "x"], "bwrap", "/workspace", EGRESS)!;
	assert.ok(off.includes("--unshare-net"), "orchestrator runs with its own network namespace");
	assert.equal(off.includes(EGRESS.socketDir), false, "internet off: no socket bind for an orchestrator either");
	const on = sandboxArgv("/ws", { folder: "alpha", orchestrator: true, internet: true }, "/bin/sh", ["-c", "x"], "bwrap", "/workspace", EGRESS)!;
	assert.ok(on.includes("--unshare-net"));
	assert.ok(on.includes(EGRESS.socketDir), "internet on: the egress socket is bound for an orchestrator too");
	assert.ok(on.includes("HTTPS_PROXY"), "proxy variables set");
	const bind = on.indexOf("--bind");
	assert.equal(on[bind + 1], "/ws", "the whole workspace is bound");
	assert.equal(on[bind + 2], "/workspace");
});

test("bridge script: starts the local bridge, waits for it, then runs the command", () => {
	const s = bridgeScript(process.execPath);
	assert.match(s, /listen\(3128,"127\.0\.0\.1"\)/);
	assert.match(s, /\/run\/pdw-egress\/proxy\.sock/);
	assert.match(s, /exec "\$0" "\$@"$/);
});

const bwrapOk = (() => {
	try {
		execFileSync("bwrap", ["--unshare-user", "--ro-bind", "/", "/", "--", "true"], { stdio: "ignore", timeout: 5000 });
		return true;
	} catch {
		return false;
	}
})();
const SKIP = bwrapOk ? false : "bwrap not installed here";

// Runs argv (async: the in-process proxy must keep answering) and returns stdout+stderr.
function run(argv: string[]): Promise<string> {
	return new Promise((resolve) => {
		const p = spawn(argv[0]!, argv.slice(1));
		let out = "";
		p.stdout.on("data", (d) => (out += d));
		p.stderr.on("data", (d) => (out += d));
		p.on("close", (code) => resolve(`rc=${code}\n${out}`));
	});
}

// A host service on loopback, and a tester inside the sandbox that probes it directly and through the proxy.
async function withHostService(fn: (port: number, hits: () => number) => Promise<void>): Promise<void> {
	let hits = 0;
	const svc: Server = createServer((s) => {
		hits++;
		s.end();
	});
	await new Promise<void>((r) => svc.listen(0, "127.0.0.1", () => r()));
	const port = (svc.address() as { port: number }).port;
	try {
		await fn(port, () => hits);
	} finally {
		await new Promise<void>((r) => svc.close(() => r()));
	}
}

test("internet off: the sandbox cannot reach a service on the host's loopback", { skip: SKIP }, async () => {
	await withHostService(async (port, hits) => {
		const folder = mkdtempSync(join(tmpdir(), "pdw-net-off-"));
		const argv = sandboxArgvForDir(folder, "/bin/bash", ["-c", `exec 3<>/dev/tcp/127.0.0.1/${port} && echo OPEN || echo CLOSED`], "bwrap");
		const out = await run(argv);
		assert.match(out, /CLOSED/);
		assert.equal(hits(), 0);
	});
});

test("internet on: the sandbox still cannot reach the host service, directly or through the proxy", { skip: SKIP }, async () => {
	await withHostService(async (port, hits) => {
		// Phase 1: the filter is the egress service on TCP; the runner socket is a relay to it.
		const egress = egressServer();
		await new Promise<void>((r) => egress.listen(0, "127.0.0.1", () => r()));
		const proxy = await startEgressRelay(mkdtempSync(join(tmpdir(), "pdw-net-on-")), "127.0.0.1", (egress.address() as { port: number }).port);
		try {
			const folder = mkdtempSync(join(tmpdir(), "pdw-net-on-f-"));
			const node = process.execPath;
			const probe = `const s=require("net").connect(3128,"127.0.0.1");let b="";s.on("connect",()=>s.write("CONNECT 127.0.0.1:${port} HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n"));s.on("data",d=>{b+=d;if(b.includes("\\r\\n\\r\\n")){console.log(b.split("\\r\\n")[0]);process.exit(0)}});s.on("close",()=>{console.log("closed");process.exit(0)});s.on("error",e=>{console.log("ERR "+e.message);process.exit(1)});setTimeout(()=>process.exit(2),8000);`;
			const argv = sandboxArgvForDir(folder, "/bin/bash", ["-c", `exec 3<>/dev/tcp/127.0.0.1/${port} && echo DIRECT-OPEN || echo DIRECT-CLOSED; ${node} -e '${probe}'`], "bwrap", "/workspace", { socketDir: proxy.dir, node });
			const out = await run(argv);
			assert.match(out, /DIRECT-CLOSED/);
			assert.match(out, /HTTP\/1\.1 403 Forbidden/);
			assert.equal(hits(), 0, "the host service was never contacted");
		} finally {
			await proxy.close();
			await new Promise<void>((r) => egress.close(() => r()));
		}
	});
});
