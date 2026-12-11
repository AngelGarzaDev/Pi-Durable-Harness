import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import ssh2 from "ssh2";
import type { Server as SshServer } from "ssh2";
const { Server, utils } = ssh2;
import { fingerprintSha256 } from "../src/portal-keys.ts";
import { runSshExec, scanHostKey, sha256FingerprintOfKey, testSshConnection, type SshHost } from "../src/ssh-exec.ts";

// In-process ssh2 server on an ephemeral port: publickey auth accepted, exec
// handled per command ("hang" never responds). All sockets are closed by the
// client helpers under test; the server is closed in after().
let server: SshServer;
let port: number;
let hostPublicLine: string;
let hostFingerprint: string;
let otherFingerprint: string;
let clientPrivatePem: string;

const hostCfg = (): SshHost => ({ host: "127.0.0.1", port, user: "tester", fingerprint: hostFingerprint });

before(async () => {
	const hostKeys = utils.generateKeyPairSync("ed25519");
	const clientKeys = utils.generateKeyPairSync("ed25519");
	const otherKeys = utils.generateKeyPairSync("ed25519");
	hostPublicLine = hostKeys.public;
	hostFingerprint = fingerprintSha256(hostPublicLine);
	otherFingerprint = fingerprintSha256(otherKeys.public);
	clientPrivatePem = clientKeys.private;

	server = new Server({ hostKeys: [hostKeys.private] }, (client) => {
		client.on("error", () => {});
		client.on("authentication", (ctx) => {
			if (ctx.method === "publickey") ctx.accept();
			else ctx.reject(["publickey"]);
		});
		client.on("ready", () => {
			client.on("session", (accept) => {
				const session = accept();
				session.on("exec", (acceptExec, _rejectExec, info) => {
					const stream = acceptExec();
					stream.on("error", () => {});
					if (info.command === "echo hi") {
						stream.write("hi\n");
						stream.exit(0);
						stream.end();
					} else if (info.command === "echo pi-durable-web-ok") {
						stream.write("pi-durable-web-ok\n");
						stream.exit(0);
						stream.end();
					} else if (info.command === "fail") {
						stream.stderr.write("boom\n");
						stream.exit(3);
						stream.end();
					} else if (info.command === "hang") {
						// Never respond; the client must time out on its own.
					} else {
						stream.stderr.write(`unknown command: ${info.command}\n`);
						stream.exit(127);
						stream.end();
					}
				});
			});
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address();
	assert.ok(address && typeof address === "object", "server has a listening address");
	port = address.port;
});

after(async () => {
	await new Promise<void>((resolve) => {
		server.close(() => resolve());
	});
});

test("scanHostKey returns the presented key, algo and fingerprint", async () => {
	const scanned = await scanHostKey("127.0.0.1", port);
	assert.equal(scanned.algo, "ssh-ed25519");
	assert.equal(scanned.base64, hostPublicLine.split(/\s+/)[1]);
	assert.equal(scanned.fingerprint, hostFingerprint);
	assert.equal(scanned.fingerprint, fingerprintSha256(hostPublicLine));
	assert.equal(sha256FingerprintOfKey(scanned.algo, scanned.base64), hostFingerprint);
});

test("testSshConnection succeeds on a matching pin and rejects a wrong pin", async () => {
	await testSshConnection(hostCfg(), clientPrivatePem);
	await assert.rejects(
		testSshConnection({ ...hostCfg(), fingerprint: otherFingerprint }, clientPrivatePem),
		/fingerprint mismatch/,
	);
});

test("runSshExec captures stdout, exit code and stderr", async () => {
	const ok = await runSshExec(hostCfg(), clientPrivatePem, "echo hi");
	assert.equal(ok.stdout, "hi\n");
	assert.equal(ok.stderr, "");
	assert.equal(ok.exitCode, 0);
	assert.equal(ok.timedOut, false);
	assert.equal(ok.truncated, false);

	const failed = await runSshExec(hostCfg(), clientPrivatePem, "fail");
	assert.equal(failed.exitCode, 3);
	assert.match(failed.stderr, /boom/);
	assert.equal(failed.timedOut, false);
});

test("runSshExec resolves timedOut quickly when the command hangs", async () => {
	const started = Date.now();
	const result = await runSshExec(hostCfg(), clientPrivatePem, "hang", 300);
	assert.equal(result.timedOut, true);
	assert.equal(result.exitCode, null);
	assert.equal(result.stdout, "");
	assert.ok(Date.now() - started < 5000, "hang test returned quickly");
});
