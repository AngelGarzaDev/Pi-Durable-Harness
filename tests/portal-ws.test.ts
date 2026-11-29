// Remote-machine access (P4): PortalStore behaviour with fake ssh-keyscan, ssh and portal calls, plus a WebSocket check
// against the real server (re-authentication gate, status without secrets). Nothing here contacts a real host.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { PortalStore, type PortalCaller } from "../src/portal.ts";
import { generatePortalKeypair, PortalConfigError } from "../src/portal-keys.ts";

// A real ed25519 host key body, so fingerprints are computed properly.
const hostKp = generatePortalKeypair("test host");
const hostKeyBody = hostKp.publicLine.split(" ")[1];
const keyscanOutput = (host: string, port = 22) => `${port === 22 ? host : `[${host}]:${port}`} ssh-ed25519 ${hostKeyBody}\n`;

function makeStore(opts: { caller?: PortalCaller; now?: () => number; ssh?: (...a: any[]) => Promise<string> } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pdw-portal-"));
	const store = new PortalStore(join(dir, "data"), join(dir, "ssh"), {
		keyscan: async (host, port) => keyscanOutput(host, port),
		ssh: opts.ssh as any,
		caller: opts.caller,
		now: opts.now,
	});
	return { store, dir, sshDir: join(dir, "ssh") };
}

test("keygen writes the key files and refuses to replace without replace=true", () => {
	const { store, sshDir } = makeStore();
	const status = store.keygen(false);
	assert.equal(status.keyPresent, true);
	assert.match(status.publicKey, /^ssh-ed25519 /);
	assert.match(status.fingerprint, /^SHA256:/);
	assert.equal(existsSync(join(sshDir, "id_ed25519")), true);
	assert.equal(existsSync(join(sshDir, "known_hosts")), true, "known_hosts exists even with no hosts");
	assert.equal(existsSync(join(sshDir, "hosts.yaml")), true);
	assert.throws(() => store.keygen(false), PortalConfigError);
	const replaced = store.keygen(true);
	assert.notEqual(replaced.publicKey, status.publicKey);
});

test("status never includes the private key", () => {
	const { store, sshDir } = makeStore();
	store.keygen(false);
	const priv = readFileSync(join(sshDir, "id_ed25519"), "utf8");
	const text = JSON.stringify(store.status());
	assert.equal(text.includes("PRIVATE KEY"), false);
	assert.equal(text.includes(priv.split("\n")[1]), false);
});

test("scan returns the fingerprint; add needs the matching fingerprint", async () => {
	const { store } = makeStore();
	store.keygen(false);
	const scan = await store.scan("lab.example", 22);
	assert.equal(scan.fingerprint, hostKp.fingerprint, "fingerprint matches the scanned host key");
	assert.match(scan.fingerprint, /^SHA256:/);
	await assert.rejects(
		store.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: "SHA256:wrong" }),
		/does not match/,
	);
	assert.deepEqual(store.loadHosts(), [], "nothing saved after a wrong fingerprint");
	// The scan survives a wrong attempt, so the right fingerprint still works.
	const added = await store.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: scan.fingerprint });
	assert.equal(added.name, "lab");
	assert.equal(store.loadHosts().length, 1);
});

test("add writes hosts.yaml and a pinned known_hosts line with the scanned key", async () => {
	const { store, sshDir } = makeStore();
	store.keygen(false);
	const scan = await store.scan("10.1.2.3", 2222);
	await store.addHost({ scanId: scan.scanId, name: "box-1", user: "deploy", confirmFingerprint: scan.fingerprint });
	const yaml = readFileSync(join(sshDir, "hosts.yaml"), "utf8");
	assert.match(yaml, /"box-1":/);
	assert.match(yaml, /host: "10\.1\.2\.3"/);
	assert.match(yaml, /port: 2222/);
	assert.match(yaml, /key: "\/ssh\/id_ed25519"/);
	assert.match(yaml, /strict_host_key_checking: true/);
	const kh = readFileSync(join(sshDir, "known_hosts"), "utf8");
	assert.equal(kh, `[10.1.2.3]:2222 ssh-ed25519 ${hostKeyBody}\n`);
});

test("a scan expires after 10 minutes", async () => {
	let now = 1_000;
	const { store } = makeStore({ now: () => now });
	store.keygen(false);
	const scan = await store.scan("lab.example", 22);
	now += 10 * 60 * 1000 + 1;
	await assert.rejects(store.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: scan.fingerprint }), /expired/);
});

test("duplicate names and bad names are refused", async () => {
	const { store } = makeStore();
	store.keygen(false);
	const a = await store.scan("lab.example", 22);
	await store.addHost({ scanId: a.scanId, name: "lab", user: "lab", confirmFingerprint: a.fingerprint });
	const b = await store.scan("other.example", 22);
	await assert.rejects(store.addHost({ scanId: b.scanId, name: "lab", user: "lab", confirmFingerprint: b.fingerprint }), /already exists/);
	await assert.rejects(store.addHost({ scanId: b.scanId, name: "Bad Name", user: "lab", confirmFingerprint: b.fingerprint }), PortalConfigError);
});

test("scan refuses option-like and invalid host input", async () => {
	const { store } = makeStore();
	await assert.rejects(store.scan("-oProxyCommand=x", 22), PortalConfigError);
	await assert.rejects(store.scan("bad host;rm", 22), PortalConfigError);
	await assert.rejects(store.scan("lab.example", 70000), PortalConfigError);
});

test("add registers the host with the live portal; a refusal is a warning, the host is still saved", async () => {
	const calls: { tool: string; args: Record<string, unknown> }[] = [];
	const { store } = makeStore({
		caller: async (tool, args) => { calls.push({ tool, args }); return { isError: false, text: "ok" }; },
	});
	store.keygen(false);
	const scan = await store.scan("lab.example", 22);
	await store.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: scan.fingerprint });
	assert.deepEqual(calls[0], {
		tool: "hosts",
		args: { action: "register", name: "lab", host: "lab.example", user: "lab", port: 22, key_path: "/ssh/id_ed25519" },
	});

	const refusing = makeStore({ caller: async () => ({ isError: true, text: "policy denied" }) });
	refusing.store.keygen(false);
	const s2 = await refusing.store.scan("lab.example", 22);
	const added = await refusing.store.addHost({ scanId: s2.scanId, name: "lab", user: "lab", confirmFingerprint: s2.fingerprint });
	assert.match(added.warning ?? "", /policy denied/);
	assert.equal(refusing.store.loadHosts().length, 1);
});

test("remove deletes the host from state, files and the live portal", async () => {
	const calls: string[] = [];
	const { store, sshDir } = makeStore({ caller: async (_t, args) => { calls.push(String(args.action)); return { isError: false, text: "" }; } });
	store.keygen(false);
	const scan = await store.scan("lab.example", 22);
	await store.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: scan.fingerprint });
	await store.removeHost("lab");
	assert.deepEqual(store.loadHosts(), []);
	assert.match(readFileSync(join(sshDir, "hosts.yaml"), "utf8"), /hosts: \{\}/);
	assert.deepEqual(calls, ["register", "remove"]);
	await assert.rejects(store.removeHost("lab"), /No host named/);
});

test("test runs the app key login with the pinned known_hosts and returns the output", async () => {
	let seen: unknown[] = [];
	const { store, sshDir } = makeStore({
		ssh: async (...args: unknown[]) => { seen = args; return "pi-durable-web-ok"; },
	});
	store.keygen(false);
	const scan = await store.scan("lab.example", 22);
	await store.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: scan.fingerprint });
	assert.equal(await store.test("lab"), "pi-durable-web-ok");
	assert.deepEqual(seen, ["lab.example", 22, "lab", join(sshDir, "known_hosts"), join(sshDir, "id_ed25519")]);
	await assert.rejects(store.test("nope"), /No host named/);
});

// ── WebSocket check against the real server ─────────────────────────

const PORT = 19900 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "p".repeat(40);
let child: ChildProcess;
let ws: WebSocket;
const messages: Record<string, any>[] = [];

before(async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-portal-ws-"));
	writeFileSync(join(dir, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(dir, "token"), TOKEN + "\n");
	writeFileSync(join(dir, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(dir, "master_key"), "ab".repeat(32) + "\n");
	child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: join(dir, "data"), PORTAL_SSH_DIR: join(dir, "ssh"),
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

test("portal-status reports no key and no portal when nothing is set up", async () => {
	const reply = await ask({ type: "portal-status" }, "portal");
	assert.equal(reply.configured, false);
	assert.equal(reply.keyPresent, false);
	assert.deepEqual(reply.hosts, []);
});

test("keygen needs the app token again", async () => {
	const reply = await ask({ type: "portal-keygen" }, "error");
	assert.match(reply.message, /Enter the app token again/);
	const status = await ask({ type: "portal-status" }, "portal");
	assert.equal(status.keyPresent, false);
});

test("after re-authentication keygen creates the key; the reply carries only the public key", async () => {
	await ask({ type: "secrets-reauth", token: TOKEN }, "secrets");
	const reply = await ask({ type: "portal-keygen" }, "portal");
	assert.equal(reply.keyPresent, true);
	assert.match(reply.publicKey, /^ssh-ed25519 /);
	assert.equal(JSON.stringify(reply).includes("PRIVATE KEY"), false);
});

test("a host-remove for an unknown host is refused with a readable message", async () => {
	const reply = await ask({ type: "portal-host-remove", name: "ghost" }, "error");
	assert.match(reply.message, /No host named "ghost"/);
});

test("a scan of a closed local port fails with a readable message, not a generic error", async () => {
	const reply = await ask({ type: "portal-scan", host: "127.0.0.1", port: 9 }, "error");
	assert.doesNotMatch(reply.message, /Something went wrong/);
});
