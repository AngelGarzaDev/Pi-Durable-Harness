// Security audit D1: a stdio MCP server runs inside bubblewrap. Checks through the real runner that the server
// cannot reach a TCP listener on loopback (the test's own process), cannot read host files outside the workspace,
// and that the internet flag is validated in mcp.json. Needs bwrap on the host; skipped if it is missing.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdtempSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "./helpers/free-port.ts";
import { checkServer } from "../src/integrations/mcp-config.ts";

const TOKEN = "s".repeat(48);
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const FIXTURE_SRC = join(import.meta.dirname, "fixtures", "mcp-probe-server.mjs");
const FIXTURE = "/workspace/mcp-probe-server.mjs";
const HAS_BWRAP = spawnSync("bwrap", ["--version"]).status === 0;
// The binary existing is not enough: the runner probe must also be able to create namespaces here
// (host may block unprivileged userns and this test env has no CAP_SYS_ADMIN). Skip, don't fail, then.
const BWRAP_OK = (() => {
	if (!HAS_BWRAP) return false;
	try {
		execFileSync("bwrap", ["--unshare-user-try", "--ro-bind", "/", "/", "--", "true"], { stdio: "ignore", timeout: 5000 });
		return true;
	} catch {
		return false;
	}
})();
let child: ChildProcess | undefined;
let listener: Server | undefined;
let listenPort = 0;
let outsideFile = "";

async function call(path: string, body: unknown): Promise<any> {
	const res = await fetch(BASE + path, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body) });
	return res.json();
}

before(async () => {
	if (!HAS_BWRAP) return;
	listener = createServer((s) => s.end());
	await new Promise<void>((resolve) => listener!.listen(0, "127.0.0.1", () => resolve()));
	listenPort = (listener!.address() as { port: number }).port;
	const base = realpathSync(mkdtempSync(join(tmpdir(), "pdw-runner-mcp-sb-")));
	const workspace = join(base, "workspace");
	mkdirSync(workspace, { recursive: true });
	copyFileSync(FIXTURE_SRC, join(workspace, "mcp-probe-server.mjs"));
	outsideFile = join(base, "outside.txt");
	writeFileSync(outsideFile, "host secret\n");
	const tokenFile = join(base, "runner_token");
	writeFileSync(tokenFile, TOKEN + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "runner/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: { ...process.env, RUNNER_HOST: "127.0.0.1", RUNNER_PORT: String(PORT), WORKSPACE_DIR: workspace, RUNNER_TOKEN_FILE: tokenFile },
		stdio: ["ignore", "pipe", "pipe"],
	});
	for (let i = 0; i < 100; i++) {
		try {
			if ((await fetch(`${BASE}/healthz`)).ok) return;
		} catch {
			/* not up yet */
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error("runner did not start");
});

after(() => {
	child?.kill();
	listener?.close();
});

test("sandboxed MCP server: loopback TCP to the test process is refused", { skip: !BWRAP_OK && "bwrap sandbox cannot run in this environment" }, async () => {
	const started = await call("/v1/mcp/start", {
		name: "probe",
		command: process.execPath,
		args: [FIXTURE],
		env: { PROBE_HOST: "127.0.0.1", PROBE_PORT: String(listenPort) },
	});
	assert.equal(started.ok, true, JSON.stringify(started));
	const result = await call("/v1/mcp/call", { name: "probe", tool: "connect", arguments: {} });
	const text: string = result.content?.[0]?.text ?? JSON.stringify(result);
	assert.notEqual(text, "connected", "sandboxed server reached a loopback port");
	await call("/v1/mcp/stop", { name: "probe" });
});

test("sandboxed MCP server: host files outside the workspace are not readable", { skip: !BWRAP_OK && "bwrap sandbox cannot run in this environment" }, async () => {
	const started = await call("/v1/mcp/start", { name: "probe", command: process.execPath, args: [FIXTURE] });
	assert.equal(started.ok, true, JSON.stringify(started));
	const outside = await call("/v1/mcp/call", { name: "probe", tool: "read", arguments: { path: outsideFile } });
	assert.match(outside.content[0].text, /error ENOENT|error EACCES/);
	const inside = await call("/v1/mcp/call", { name: "probe", tool: "read", arguments: { path: FIXTURE } });
	assert.equal(inside.content[0].text, "readable");
	await call("/v1/mcp/stop", { name: "probe" });
});

test("mcp.json: internet must be a boolean, and only for local programs", () => {
	assert.equal(checkServer("ok", { command: "node", internet: true }).error, undefined);
	assert.match(checkServer("bad", { command: "node", internet: "yes" }).error ?? "", /internet must be true or false/);
	assert.match(checkServer("remote", { url: "https://example.com/mcp", internet: true }).error ?? "", /applies only to local programs/);
});
