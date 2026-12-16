import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
	PortalConfigError,
	assertPublicLine,
	fingerprintSha256,
	generatePortalKeypair,
	knownHostsLine,
	pickScannedKey,
	renderHostsYaml,
	validateHost,
	writeHostFiles,
	writeKeypair,
} from "../src/secrets/portal-keys.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "pdw-portal-"));
const hasSshKeygen = spawnSync("ssh-keygen", ["-?"], { encoding: "utf8" }).error === undefined;

test("generated ed25519 key: public line is valid and fingerprint matches ssh-keygen", (t) => {
	const kp = generatePortalKeypair("test");
	assert.match(kp.publicLine, /^ssh-ed25519 [A-Za-z0-9+/=]+ test$/);
	assert.match(kp.privatePem, /^-----BEGIN OPENSSH PRIVATE KEY-----/);
	assertPublicLine(kp.publicLine);
	assert.equal(kp.fingerprint, fingerprintSha256(kp.publicLine));
	if (!hasSshKeygen) return t.skip("ssh-keygen not installed");
	const dir = tmp();
	writeKeypair(dir, kp);
	const r = spawnSync("ssh-keygen", ["-lf", join(dir, "id_ed25519.pub")], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	assert.ok(r.stdout.includes(kp.fingerprint), `ssh-keygen said: ${r.stdout}`);
});

test("private key file is mode 0600, public key 0644", () => {
	const dir = tmp();
	writeKeypair(dir, generatePortalKeypair());
	assert.equal(statSync(join(dir, "id_ed25519")).mode & 0o777, 0o600);
	assert.equal(statSync(join(dir, "id_ed25519.pub")).mode & 0o777, 0o644);
});

test("assertPublicLine rejects other key types and garbage", () => {
	assert.throws(() => assertPublicLine("ssh-rsa AAAA x"), PortalConfigError);
	assert.throws(() => assertPublicLine("ssh-ed25519 !!!"), PortalConfigError);
});

test("validateHost accepts good input and rejects bad names, hosts, users and ports", () => {
	const ok = validateHost({ name: "lab", host: "127.0.0.1", user: "lab", port: 2222 });
	assert.deepEqual(ok, { name: "lab", host: "127.0.0.1", user: "lab", port: 2222, strictHostKeyChecking: true });
	assert.equal(validateHost({ name: "web-1", host: "box.example.com", user: "root" }).port, 22);
	assert.throws(() => validateHost({ name: "Bad Name", host: "a", user: "x" }), PortalConfigError);
	assert.throws(() => validateHost({ name: "ok", host: "a b", user: "x" }), PortalConfigError);
	assert.throws(() => validateHost({ name: "ok", host: "a", user: "x; rm -rf /" }), PortalConfigError);
	assert.throws(() => validateHost({ name: "ok", host: "a", user: "x", port: 70000 }), PortalConfigError);
});

test("hosts.yaml renders a mapping under hosts, quoting every value", () => {
	const yaml = renderHostsYaml([{ name: "lab", host: "127.0.0.1", user: "lab", port: 2222, strictHostKeyChecking: true }]);
	assert.match(yaml, /^hosts:\n  "lab":\n/m);
	assert.match(yaml, /^    port: 2222$/m);
	assert.match(yaml, /^    key: "\/ssh\/id_ed25519"$/m);
	assert.match(yaml, /^    known_hosts: "\/ssh\/known_hosts"$/m);
	assert.match(yaml, /^    strict_host_key_checking: true$/m);
	assert.equal(renderHostsYaml([]).includes("hosts: {}"), true);
});

test("hosts.yaml rejects duplicate names", () => {
	const h = { name: "lab", host: "a.example", user: "x", port: 22, strictHostKeyChecking: true };
	assert.throws(() => renderHostsYaml([h, h]), /duplicate host name/);
});

test("hosts.yaml parses as YAML (round trip through pyyaml when available)", (t) => {
	const yaml = renderHostsYaml([{ name: "lab", host: "127.0.0.1", user: "lab", port: 2222, strictHostKeyChecking: false }]);
	const py = spawnSync("python3", ["-c", "import sys,yaml,json;print(json.dumps(yaml.safe_load(sys.stdin.read())))"], {
		input: yaml,
		encoding: "utf8",
	});
	if (py.status !== 0) return t.skip("python3 with pyyaml not available");
	const data = JSON.parse(py.stdout);
	assert.deepEqual(data.hosts.lab, {
		host: "127.0.0.1",
		port: 2222,
		user: "lab",
		key: "/ssh/id_ed25519",
		known_hosts: "/ssh/known_hosts",
		strict_host_key_checking: false,
	});
});

const KEYSCAN = [
	"# 127.0.0.1:2222 SSH-2.0-OpenSSH_9.2",
	"[127.0.0.1]:2222 ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBExample==",
	"[127.0.0.1]:2222 ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleEd25519KeyBody0000000000000000000",
	"[127.0.0.1]:2222 ssh-rsa AAAAB3NzaC1yc2EAAAADAQABExampleRsa==",
].join("\n");

test("pickScannedKey prefers ed25519 and computes its fingerprint", () => {
	const k = pickScannedKey(KEYSCAN);
	assert.ok(k);
	assert.equal(k.keyType, "ssh-ed25519");
	assert.equal(k.fingerprint, fingerprintSha256(`ssh-ed25519 ${k.keyBody}`));
	assert.equal(pickScannedKey("# nothing here\n"), null);
});

test("known_hosts uses bracketed form for non-22 ports", () => {
	const k = { keyType: "ssh-ed25519", keyBody: "AAAA", fingerprint: "SHA256:x" };
	assert.equal(knownHostsLine("example.com", 22, k), "example.com ssh-ed25519 AAAA");
	assert.equal(knownHostsLine("127.0.0.1", 2222, k), "[127.0.0.1]:2222 ssh-ed25519 AAAA");
});

test("writeHostFiles writes known_hosts and hosts.yaml", () => {
	const dir = tmp();
	const files = writeHostFiles(
		dir,
		[{ name: "lab", host: "127.0.0.1", user: "lab", port: 2222, strictHostKeyChecking: true }],
		["[127.0.0.1]:2222 ssh-ed25519 AAAA"],
	);
	assert.equal(readFileSync(files.knownHosts, "utf8"), "[127.0.0.1]:2222 ssh-ed25519 AAAA\n");
	assert.match(readFileSync(files.hostsYaml, "utf8"), /^hosts:/m);
});

test("private key is in OpenSSH format and ssh-keygen derives the same public key from it", (t) => {
	if (!hasSshKeygen) return t.skip("ssh-keygen not installed");
	const kp = generatePortalKeypair("derive");
	const dir = tmp();
	const file = join(dir, "id_ed25519");
	writeFileSync(file, kp.privatePem, { mode: 0o600 });
	chmodSync(file, 0o600);
	const out = spawnSync("ssh-keygen", ["-y", "-f", file], { encoding: "utf8" });
	assert.equal(out.status, 0, out.stderr);
	assert.equal(out.stdout.trim().split(" ")[1], kp.publicLine.split(" ")[1]);
});
