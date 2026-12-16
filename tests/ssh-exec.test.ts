import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import ssh2 from "ssh2";
import type { Server as SshServer } from "ssh2";
const { Server, utils } = ssh2;
import { fingerprintSha256 } from "../src/secrets/portal-keys.ts";
import { runSshExec, scanHostKey, sha256FingerprintOfKey, testSshConnection, type SshHost } from "../src/secrets/ssh-exec.ts";

// In-process ssh2 server on an ephemeral port: publickey auth accepted, exec
// handled per command ("hang" never responds). All sockets are closed by the
// client helpers under test; the server is closed in after().
let server: SshServer;
let port: number;
let hostPublicLine: string;
let hostFingerprint: string;
let otherFingerprint: string;
let clientPrivatePem: string;
let lastCommand = "";

// runSshExec wraps commands in a login shell by default; unwrap here the way a login shell would run it.
function unwrapLoginShell(command: string): string {
	return command.startsWith("bash -lc '") && command.endsWith("'") ? command.slice(10, -1).replace(/'\\''/g, "'") : command;
}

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
					lastCommand = info.command;
					const command = unwrapLoginShell(info.command);
					if (command === "echo hi") {
						stream.write("hi\n");
						stream.exit(0);
						stream.end();
					} else if (command === "echo pi-durable-web-ok") {
						stream.write("pi-durable-web-ok\n");
						stream.exit(0);
						stream.end();
					} else if (command === "echo 'hi there'") {
						stream.write("hi there\n");
						stream.exit(0);
						stream.end();
					} else if (command === "big") {
						stream.write("x".repeat(700_000));
						stream.exit(0);
						stream.end();
					} else if (command === "fail") {
						stream.stderr.write("boom\n");
						stream.exit(3);
						stream.end();
					} else if (command === "hang") {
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

test("runSshExec wraps commands in a login shell by default and honours login:false", async () => {
	const ok = await runSshExec(hostCfg(), clientPrivatePem, "echo hi");
	assert.equal(ok.stdout, "hi\n");
	assert.match(lastCommand, /^bash -lc '/);
	const quoted = await runSshExec(hostCfg(), clientPrivatePem, "echo 'hi there'");
	assert.equal(quoted.stdout, "hi there\n");
	const raw = await runSshExec(hostCfg(), clientPrivatePem, "echo hi", undefined, { login: false });
	assert.equal(raw.stdout, "hi\n");
	assert.equal(lastCommand, "echo hi");
});

test("runSshExec caps output at 512KiB by default and honours a larger maxOutputBytes", async () => {
	const capped = await runSshExec(hostCfg(), clientPrivatePem, "big");
	assert.equal(capped.truncated, true);
	assert.equal(capped.stdout.length, 512 * 1024);
	const big = await runSshExec(hostCfg(), clientPrivatePem, "big", undefined, { maxOutputBytes: 2_000_000 });
	assert.equal(big.truncated, false);
	assert.equal(big.stdout.length, 700_000);
});
