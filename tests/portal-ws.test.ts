// Remote-machine access: PortalStore as a client of the portal admin API, plus WebSocket checks against the real server
// (re-authentication gate, status without secrets). The admin API is a stateful fake running in this process; the
// real one is deploy/portal/admin.py (tested by deploy/portal/test_admin.py). Nothing here contacts a real host.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { PortalStore } from "../src/portal.ts";
import { PortalConfigError } from "../src/portal-keys.ts";
import { freePort } from "./helpers/free-port.ts";

const ADMIN_TOKEN = "a".repeat(40);
const FP = "SHA256:Z9xYfakeFingerprintForTheTestHostKeyAAAAAAAAAAAA";

// A stateful stand-in for deploy/portal/admin.py. It records calls so tests can check what the app asked for.
interface FakeAdmin {
	url: string;
	calls: { method: string; path: string; body: any }[];
	hosts: string[];
	keyPresent: boolean;
	close(): Promise<void>;
}

async function startFakeAdmin(): Promise<FakeAdmin> {
	const fake = { keyPresent: false, hosts: [] as string[], calls: [] as FakeAdmin["calls"] };
	let scanCount = 0;
	const scans = new Map<string, { host: string; port: number; fingerprint: string }>();
	const send = (res: ServerResponse, status: number, body: unknown) => {
		res.writeHead(status, { "content-type": "application/json" });
		res.end(JSON.stringify(body));
	};
	const status = () => ({
		keyPresent: fake.keyPresent,
		fingerprint: fake.keyPresent ? "SHA256:key" : "",
		publicKey: fake.keyPresent ? "ssh-ed25519 AAAAfake portal" : "",
		hosts: fake.hosts.map((name) => ({ name, host: `${name}.lan`, port: 22, user: "lab", fingerprint: FP })),
	});
	const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
		if (req.headers.authorization !== `Bearer ${ADMIN_TOKEN}`) return send(res, 401, { error: "unauthorised" });
		let raw = "";
		for await (const chunk of req) raw += chunk;
		const body = raw ? JSON.parse(raw) : undefined;
		const path = req.url ?? "";
		fake.calls.push({ method: req.method ?? "", path, body });
		if (req.method === "GET" && path === "/status") return send(res, 200, status());
		if (req.method === "POST" && path === "/keygen") {
			if (fake.keyPresent && body?.replace !== true) return send(res, 409, { error: "A key already exists. Replacing it stops logins that use the old key." });
			fake.keyPresent = true;
			return send(res, 200, status());
		}
		if (req.method === "POST" && path === "/scan") {
			if (body.host === "closed.test") return send(res, 502, { error: "Could not reach closed.test:22." });
			const scanId = `scan-${++scanCount}`;
			scans.set(scanId, { host: body.host, port: body.port, fingerprint: FP });
			return send(res, 200, { scanId, host: body.host, port: body.port, keyType: "ssh-ed25519", fingerprint: FP });
		}
		if (req.method === "POST" && path === "/hosts") {
			const scan = scans.get(body.scanId);
			if (!scan) return send(res, 400, { error: "The scan expired or was already used. Scan the host again." });
			scans.delete(body.scanId);
			if (body.confirmFingerprint !== scan.fingerprint) return send(res, 400, { error: "The fingerprint does not match the scanned key. Nothing was saved." });
			if (fake.hosts.includes(body.name)) return send(res, 409, { error: `A host named "${body.name}" already exists.` });
			fake.hosts.push(body.name);
			return send(res, 200, { name: body.name, user: body.user, host: scan.host, port: scan.port, fingerprint: scan.fingerprint, warning: null });
		}
		const del = path.match(/^\/hosts\/(.+)$/);
		if (req.method === "DELETE" && del) {
			const name = decodeURIComponent(del[1]);
			if (!fake.hosts.includes(name)) return send(res, 404, { error: `No host named "${name}".` });
			fake.hosts = fake.hosts.filter((h) => h !== name);
			return send(res, 200, { removed: name, warning: null });
		}
		const test = path.match(/^\/test\/(.+)$/);
		if (req.method === "POST" && test) {
			const name = decodeURIComponent(test[1]);
			if (!fake.hosts.includes(name)) return send(res, 404, { error: `No host named "${name}".` });
			return send(res, 200, { output: "pi-durable-web-ok" });
		}
		return send(res, 404, { error: "not found" });
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
	const port = (server.address() as { port: number }).port;
	return {
		url: `http://127.0.0.1:${port}`,
		calls: fake.calls,
		get hosts() { return fake.hosts; },
		get keyPresent() { return fake.keyPresent; },
		close: () => new Promise<void>((resolve) => server.close(() => resolve())),
	};
}

function tokenFile(content: string): string {
	const dir = mkdtempSync(join(tmpdir(), "pdw-portal-tok-"));
	const file = join(dir, "admin_token");
	writeFileSync(file, content + "\n");
	return file;
}

// ── PortalStore against the fake admin API ──────────────────────────

const admin: FakeAdmin = await startFakeAdmin();
after(async () => { await admin.close(); });

function store(url = () => admin.url, token = ADMIN_TOKEN): PortalStore {
	return new PortalStore(url(), tokenFile(token));
}

test("status reports the key and hosts; it never carries private key material", async () => {
	const s = store();
	const status = await s.status(true);
	assert.equal(typeof status.keyPresent, "boolean");
	assert.equal(status.connected, true);
	assert.equal(JSON.stringify(status).includes("PRIVATE KEY"), false);
});

test("keygen refuses to replace an existing key unless replace is true", async () => {
	const s = store();
	await s.keygen(true);
	await assert.rejects(s.keygen(false), /already exists/);
	const replaced = await s.keygen(true);
	assert.equal(replaced.keyPresent, true);
});

test("scan validates the host and port on the client before calling the admin API", async () => {
	const s = store();
	const before = admin.calls.length;
	await assert.rejects(s.scan("-oProxyCommand=evil", 22), PortalConfigError);
	await assert.rejects(s.scan("bad host;rm", 22), PortalConfigError);
	await assert.rejects(s.scan("lab.example", 70000), /Port must be/);
	assert.equal(admin.calls.length, before, "no request for invalid input");
});

test("scan then add: the fingerprint must match the scanned key", async () => {
	const s = store();
	const scan = await s.scan("lab.example", 22);
	assert.equal(scan.fingerprint, FP);
	await assert.rejects(
		s.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: "SHA256:wrong" }),
		/does not match/,
	);
});

test("add a host, then the scan id cannot be reused", async () => {
	const s = store();
	const scan = await s.scan("lab.example", 22);
	const added = await s.addHost({ scanId: scan.scanId, name: "lab2", user: "lab", confirmFingerprint: scan.fingerprint });
	assert.equal(added.name, "lab2");
	assert.equal(added.fingerprint, FP);
	await assert.rejects(
		s.addHost({ scanId: scan.scanId, name: "lab3", user: "lab", confirmFingerprint: scan.fingerprint }),
		/expired|already used/,
	);
});

test("test runs a login through the admin API and returns the output", async () => {
	const s = store();
	assert.equal(await s.test("lab2"), "pi-durable-web-ok");
	await assert.rejects(s.test("nope"), /No host named/);
});

test("remove calls DELETE with the encoded name", async () => {
	const s = store();
	await s.removeHost("lab2");
	assert.equal(admin.hosts.includes("lab2"), false);
	assert.equal(admin.calls.at(-1)?.method, "DELETE");
	await assert.rejects(s.removeHost("ghost"), /No host named "ghost"/);
});

test("a wrong admin token is reported as a token problem, not a generic failure", async () => {
	const s = store(() => admin.url, "wrong-token");
	const status = await s.status(false);
	assert.match(status.error ?? "", /rejected the admin token/);
});

test("an unreachable admin API is reported readably and status still returns", async () => {
	const s = store(() => "http://127.0.0.1:9");
	const status = await s.status(false);
	assert.match(status.error ?? "", /not reachable/);
	assert.equal(status.keyPresent, false);
});

test("an unconfigured store refuses every action with a readable message", async () => {
	const s = store(() => "");
	assert.equal(s.configured, false);
	await assert.rejects(s.keygen(false), /Remote access is not configured/);
});

// ── WebSocket check against the real server ─────────────────────────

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
	writeFileSync(join(dir, "admin_token"), ADMIN_TOKEN + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: dataDir,
			PORTAL_ADMIN_URL: admin.url, PORTAL_ADMIN_TOKEN_FILE: join(dir, "admin_token"),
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

test("portal-status is configured through the admin URL and reports no secrets", async () => {
	const reply = await ask({ type: "portal-status" }, "portal");
	assert.equal(reply.configured, true);
	assert.equal(JSON.stringify(reply).includes("PRIVATE KEY"), false);
});

test("keygen needs the app token again; nothing is created", async () => {
	const keysBefore = admin.calls.filter((c) => c.path === "/keygen").length;
	const reply = await ask({ type: "portal-keygen" }, "error");
	assert.match(reply.message, /Enter the app token again/);
	assert.equal(admin.calls.filter((c) => c.path === "/keygen").length, keysBefore);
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

test("a host-remove for an unknown host is refused with a readable message", async () => {
	const reply = await ask({ type: "portal-host-remove", name: "ghost" }, "error");
	assert.match(reply.message, /No host named "ghost"/);
});

test("a scan of a host that cannot be reached fails with a readable message, not a generic error", async () => {
	const reply = await ask({ type: "portal-scan", host: "closed.test", port: 22 }, "error");
	assert.match(reply.message, /Could not reach closed\.test/);
	assert.doesNotMatch(reply.message, /Something went wrong/);
});
