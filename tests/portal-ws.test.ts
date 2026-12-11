// Remote access is local: PortalStore keeps the key in the encrypted secret store and hosts in
// DATA_DIR/ssh/hosts.json. WebSocket checks against the real server (re-authentication gate, status without
// secrets). No portal container and no real SSH host is contacted; the scan test uses an invalid host only.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { freePort } from "./helpers/free-port.ts";

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "p".repeat(40);
let child: ChildProcess;
let ws: WebSocket;
let dataDir = "";
const messages: Record<string, any>[] = [];

before(async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-portal-ws-"));
	dataDir = join(dir, "data");
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: dataDir,
			ANTHROPIC_API_KEY_FILE: join(dir, "key"), APP_TOKEN_FILE: join(dir, "token"), RUNNER_TOKEN_FILE: join(dir, "runner_token"),
			MASTER_KEY_FILE: join(dir, "master_key"), RUNNER_URL: "http://127.0.0.1:9",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	await new Promise<void>((resolve, reject) => {
		let out = "";
		child.stdout!.on("data", (d) => { out += d; if (out.includes("listening")) resolve(); });
		child.stderr!.on("data", (d) => { out += d; });
		child.on("exit", () => reject(new Error("server exited: " + out)));
	});
	const r = await fetch(`${BASE}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }), redirect: "manual" });
	const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, origin: BASE } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
});

after(() => { ws?.close(); child?.kill(); });

async function ask(payload: Record<string, unknown>, type: string): Promise<Record<string, any>> {
	for (let i = messages.length - 1; i >= 0; i--) if (messages[i].type === type) messages.splice(i, 1);
	ws.send(JSON.stringify(payload));
	const end = Date.now() + 10_000;
	while (Date.now() < end) {
		const i = messages.findIndex((m) => m.type === type);
		if (i >= 0) return messages.splice(i, 1)[0];
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("no " + type);
}

test("portal-status shows the empty local store (no key, no hosts) and no secrets", async () => {
	const reply = await ask({ type: "portal-status" }, "portal");
	assert.equal(reply.configured, true);
	assert.equal(reply.keyPresent, false);
	assert.equal(reply.publicKey, "");
	assert.deepEqual(reply.hosts, []);
	assert.equal(JSON.stringify(reply).includes("PRIVATE KEY"), false);
});

test("keygen needs the app token again; nothing is created", async () => {
	const reply = await ask({ type: "portal-keygen" }, "error");
	assert.match(reply.message, /Enter the app token again/);
	const status = await ask({ type: "portal-status" }, "portal");
	assert.equal(status.keyPresent, false);
});

test("after re-authentication keygen creates the key; the reply carries only the public key", async () => {
	await ask({ type: "secrets-reauth", token: TOKEN }, "secrets");
	const reply = await ask({ type: "portal-keygen", replace: true }, "portal");
	assert.equal(reply.keyPresent, true);
	assert.match(reply.publicKey, /^ssh-ed25519 /);
	assert.equal(JSON.stringify(reply).includes("PRIVATE KEY"), false);
	const audit = readFileSync(join(dataDir, "portal-audit.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
	const keygen = audit.find((e) => e.action === "keygen");
	assert.ok(keygen, "keygen is audited");
	assert.equal(keygen.replaced, true);
	assert.equal(JSON.stringify(audit).includes("PRIVATE KEY"), false);
});

test("testing an unknown host fails readably", async () => {
	const reply = await ask({ type: "portal-test", name: "ghost" }, "portal-test");
	assert.equal(reply.ok, false);
	assert.match(reply.output, /No host named "ghost"/);
});

test("a host-remove for an unknown host is refused with a readable message", async () => {
	const reply = await ask({ type: "portal-host-remove", name: "ghost" }, "error");
	assert.match(reply.message, /No host named "ghost"/);
});

test("a scan of an invalid host fails with a readable message, not a generic error", async () => {
	const reply = await ask({ type: "portal-scan", host: "-oProxyCommand=evil", port: 22 }, "error");
	assert.match(reply.message, /Enter a hostname or IP address/);
	assert.doesNotMatch(reply.message, /Something went wrong/);
});
