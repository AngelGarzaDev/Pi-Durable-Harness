// Remote access is local now: PortalStore keeps the SSH key in the (stubbed) encrypted secret store and the
// hosts in DATA_DIR/ssh/hosts.json, scanning via an injected fake (no network). The MCP manager takes a fake
// PortalAccess: there is no "portal" pseudo-entry in list() and each configured host becomes an ssh-<host> server whose
// only tool is mcp__ssh-<host>__remote_exec (host argument fixed to that host).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { McpManager, type PortalAccess } from "../src/integrations/mcp.ts";
import { PortalStore } from "../src/secrets/portal.ts";
import { fingerprintSha256 } from "../src/secrets/portal-keys.ts";
import type { SecretStore } from "../src/secrets/secret-store.ts";
import { sha256FingerprintOfKey } from "../src/secrets/ssh-exec.ts";

const HOST_KEY_BASE64 = Buffer.alloc(32, 7).toString("base64");
const HOST_KEY = { algo: "ssh-ed25519", base64: HOST_KEY_BASE64, fingerprint: sha256FingerprintOfKey("ssh-ed25519", HOST_KEY_BASE64) };

function makeStore() {
	const dir = mkdtempSync(join(tmpdir(), "portal-local-"));
	const values = new Map<string, string>();
	// Mimics the real secret store's rejection of control characters/newlines, so a plaintext PEM would fail here.
	const secretStore = {
		read: (name: string) => values.get(name),
		set: (name: string, value: string) => {
			if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error("The value must not contain control characters or line breaks.");
			values.set(name, value);
		},
	} as unknown as SecretStore;
	const store = new PortalStore(dir, secretStore, { scanHostKey: async () => ({ ...HOST_KEY }) });
	return { dir, store, values };
}

test("empty status: no key, no hosts, still configured", async () => {
	const { store } = makeStore();
	assert.equal(store.configured, true);
	const status = await store.status();
	assert.equal(status.keyPresent, false);
	assert.equal(status.publicKey, "");
	assert.equal(status.fingerprint, "");
	assert.deepEqual(status.hosts, []);
	assert.equal(status.connected, false);
	assert.equal(status.error, undefined);
	assert.deepEqual(await store.listHostNames(), []);
});

test("keygen stores a key, refuses a second one, and rotates only on request", async () => {
	const { store } = makeStore();
	const made = await store.keygen(false);
	assert.equal(made.keyPresent, true);
	assert.match(made.publicKey, /^ssh-ed25519 /);
	assert.equal(made.fingerprint, fingerprintSha256(made.publicKey));
	await assert.rejects(store.keygen(false), /already exists/);
	const rotated = await store.keygen(true);
	assert.equal(rotated.keyPresent, true);
	assert.match(rotated.publicKey, /^ssh-ed25519 /);
	assert.notEqual(rotated.publicKey, made.publicKey);
	assert.equal(JSON.stringify(rotated).includes("PRIVATE KEY"), false);
});

test("scan validates host and port before scanning", async () => {
	const { store } = makeStore();
	await assert.rejects(store.scan("-oProxyCommand=evil", 22), /Enter a hostname or IP address/);
	await assert.rejects(store.scan("bad host;rm", 22), /Enter a hostname or IP address/);
	await assert.rejects(store.scan("lab.example", 70000), /Port must be 1 to 65535/);
});

test("scan + addHost: the fingerprint must match, the scanId is single-use, files land on disk", async () => {
	const { dir, store } = makeStore();
	const scan = await store.scan("lab.example", 22);
	assert.equal(scan.host, "lab.example");
	assert.equal(scan.port, 22);
	assert.equal(scan.keyType, "ssh-ed25519");
	assert.equal(scan.fingerprint, HOST_KEY.fingerprint);

	await assert.rejects(
		store.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: "SHA256:wrong" }),
		/does not match/,
	);
	// A mismatched confirmation does not consume the scan: correcting it succeeds.
	const added = await store.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: scan.fingerprint });
	assert.deepEqual(added, { name: "lab", user: "lab", host: "lab.example", port: 22, fingerprint: HOST_KEY.fingerprint });

	const onDisk = JSON.parse(readFileSync(join(dir, "ssh", "hosts.json"), "utf8"));
	assert.equal(onDisk.version, 1);
	assert.equal(onDisk.hosts.length, 1);
	assert.equal(onDisk.hosts[0].name, "lab");
	assert.match(onDisk.hosts[0].knownHostsLine, new RegExp(HOST_KEY_BASE64.replace(/\+/g, "\\+")));
	assert.ok(onDisk.hosts[0].knownHostsLine.startsWith("lab.example ssh-ed25519 "));

	const status = await store.status();
	assert.deepEqual(status.hosts, [{ name: "lab", host: "lab.example", port: 22, user: "lab", fingerprint: HOST_KEY.fingerprint }]);
	assert.deepEqual(await store.listHostNames(), ["lab"]);

	// The scanId cannot be reused.
	await assert.rejects(
		store.addHost({ scanId: scan.scanId, name: "lab2", user: "lab", confirmFingerprint: scan.fingerprint }),
		/expired or was already used/,
	);

	// A duplicate name is refused (with a fresh scan).
	const scan2 = await store.scan("lab.example", 22);
	await assert.rejects(
		store.addHost({ scanId: scan2.scanId, name: "lab", user: "lab", confirmFingerprint: scan2.fingerprint }),
		/already exists/,
	);
});

test("removeHost drops the host and refuses a second removal", async () => {
	const { store } = makeStore();
	const scan = await store.scan("lab.example", 22);
	await store.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: scan.fingerprint });
	assert.deepEqual(await store.removeHost("lab"), {});
	assert.deepEqual(await store.listHostNames(), []);
	await assert.rejects(store.removeHost("lab"), /No host named "lab"/);
});

test("test() and runExec() without a key refuse with the no-key message", async () => {
	const { store } = makeStore();
	const scan = await store.scan("lab.example", 22);
	await store.addHost({ scanId: scan.scanId, name: "lab", user: "lab", confirmFingerprint: scan.fingerprint });
	await assert.rejects(store.test("lab"), /No SSH key/);
	await assert.rejects(store.runExec("lab", "echo hi"), /No SSH key/);
	await assert.rejects(store.test("ghost"), /No host named "ghost"/);
	await assert.rejects(store.runExec("ghost", "echo hi"), /Unknown SSH host "ghost"/);
});

test("corrupt hosts.json is reported in status.error, never thrown", async () => {
	const { dir, store } = makeStore();
	const sshDir = join(dir, "ssh");
	mkdirSync(sshDir, { recursive: true });
	writeFileSync(join(sshDir, "hosts.json"), "{not json");
	const status = await store.status();
	assert.deepEqual(status.hosts, []);
	assert.match(status.error ?? "", /hosts\.json/);
	await assert.rejects(store.listHostNames(), /hosts\.json/);
});

// ── McpManager with a fake PortalAccess ────────────────────────────────

function makePortal(names: string[]) {
	const calls: [string, string, number | undefined][] = [];
	const portal: PortalAccess = {
		listHostNames: async () => [...names],
		runExec: async (name, command, timeoutMs) => {
			calls.push([name, command, timeoutMs]);
			return { stdout: "hello\n", stderr: "", exitCode: 0, timedOut: false, truncated: false };
		},
	};
	return { portal, calls };
}

function makeManager(portal: PortalAccess) {
	const dir = mkdtempSync(join(tmpdir(), "portal-mcp-local-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: {} }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, "http://127.0.0.1:9", "t".repeat(48), [], portal);
	return { registry, mcp };
}

const toolNames = (r: ReturnType<typeof createRegistry>) => r.snapshot().tools().map((x) => x.tool.name);

test("there is no portal pseudo-entry and each host gets an ssh-<host> remote_exec tool bound to that host", async () => {
	const names = ["alpha"];
	const { portal, calls } = makePortal(names);
	const { registry, mcp } = makeManager(portal);
	try {
		assert.deepEqual(await mcp.start(), []);
		assert.equal(mcp.list().some((s) => s.name === "portal"), false, "no portal pseudo-entry in list()");
		const ssh = mcp.list().find((s) => s.name === "ssh-alpha")!;
		assert.equal(ssh.kind, "ssh");
		assert.equal(ssh.state, "ready", ssh.error);
		assert.equal(ssh.toolCount, 1);
		assert.ok(toolNames(registry).includes("mcp__ssh-alpha__remote_exec"));

		const tool = registry.snapshot().tools().find((x) => x.tool.name === "mcp__ssh-alpha__remote_exec")!.tool as any;
		assert.equal("host" in (tool.parameters?.properties ?? {}), false, "the model must not choose the host");
		const result = await tool.execute({ command: "echo hello" }, {} as any);
		assert.equal(result.isError, false);
		assert.match(JSON.stringify(result.output), /hello/);
		assert.deepEqual(calls, [["alpha", "echo hello", undefined]]);

		// An empty command is refused without calling runExec.
		const empty = await tool.execute({ command: "  " }, {} as any);
		assert.equal(empty.isError, true);
		assert.equal(calls.length, 1);
	} finally {
		await mcp.stopAll();
	}
});

test("refreshHosts drops ssh-<host> servers whose hosts left the list; still no portal entry", async () => {
	const names = ["alpha"];
	const { portal } = makePortal(names);
	const { registry, mcp } = makeManager(portal);
	try {
		await mcp.start();
		assert.ok(mcp.list().some((s) => s.name === "ssh-alpha"));
		names.length = 0;
		await mcp.refreshHosts();
		assert.equal(mcp.list().some((s) => s.name === "ssh-alpha"), false);
		assert.equal(mcp.list().some((s) => s.name === "portal"), false, "still no portal pseudo-entry after refreshHosts");
		assert.equal(toolNames(registry).includes("mcp__ssh-alpha__remote_exec"), false);
	} finally {
		await mcp.stopAll();
	}
});
