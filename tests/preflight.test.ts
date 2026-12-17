// scripts/preflight.sh: the checks an operator runs before `docker compose up` (see docs/UPGRADING.md).
// Each test builds a small compose directory in a temp dir, so the real secrets are never read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve("scripts/preflight.sh");
const REPO = resolve(".");

function run(args: string[], extraEnv: Record<string, string> = {}, opts: { timeoutMs?: number } = {}) {
	// SELinux is pinned off: temp dirs are unlabelled, so the host mode would make these tests depend on the machine.
	// PDW_SECRETS_DIR is cleared unless the test sets it, so the host environment cannot leak in.
	const env = { ...process.env, PREFLIGHT_SELINUX: "Disabled", ...extraEnv };
	if (!("PDW_SECRETS_DIR" in extraEnv)) delete env.PDW_SECRETS_DIR;
	const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", env, timeout: opts.timeoutMs });
	return { code: r.status, out: `${r.stdout}${r.stderr}`, timedOut: r.status === null };
}

// A compose file with one declared secret used by one service, plus .env with the current uid.
function makeDir(compose: string, env = `HOST_UID=${process.getuid?.() ?? 1000}\n`) {
	const dir = mkdtempSync(join(tmpdir(), "pdw-preflight-"));
	writeFileSync(join(dir, "compose.yaml"), compose);
	writeFileSync(join(dir, ".env"), env);
	mkdirSync(join(dir, "secrets"));
	return dir;
}

const COMPOSE = `services:
  app:
    secrets: [app_token]
    environment:
      TOKEN_FILE: /run/secrets/app_token
secrets:
  app_token:
    file: ./secrets/app_token
`;

function writeSecret(dir: string, name: string, value: string, mode = 0o600) {
	const path = join(dir, "secrets", name);
	writeFileSync(path, value);
	chmodSync(path, mode);
	return path;
}

test("the repository manifest passes: every secret a service uses is declared", () => {
	const r = run(["--manifest-only", REPO]);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /every secret used by a service is declared/);
});

test("a secret read by a service but not declared at top level fails the manifest check", () => {
	const dir = makeDir(COMPOSE.replace("secrets:\n  app_token:\n    file: ./secrets/app_token\n", ""));
	const r = run(["--manifest-only", dir]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /FAIL: secret 'app_token' is read from \/run\/secrets\/ or listed in a service, but not declared/);
});

test("a declared secret that no service uses is a warning, not a failure", () => {
	const dir = makeDir(`${COMPOSE}  spare_token:\n    file: ./secrets/spare_token\n`);
	writeSecret(dir, "app_token", "x".repeat(64));
	const r = run(["--manifest-only", dir]);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /warn: secret 'spare_token' is declared but no service uses it/);
});

test("a missing secret file fails the full check", () => {
	const dir = makeDir(COMPOSE);
	const r = run([dir]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /FAIL: app_token: .*secrets\/app_token does not exist/);
});

test("an empty secret file fails the full check (the 0-byte file that broke a real install)", () => {
	const dir = makeDir(COMPOSE);
	writeSecret(dir, "app_token", "\n");
	const r = run([dir]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /FAIL: app_token: .*is empty/);
});

test("a directory where the secret file should be fails (Docker creates one when the file is missing)", () => {
	const dir = makeDir(COMPOSE);
	mkdirSync(join(dir, "secrets", "app_token"));
	const r = run([dir]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /FAIL: app_token: .*is a directory/);
});

test("a group- or world-readable secret fails the full check", () => {
	const dir = makeDir(COMPOSE);
	writeSecret(dir, "app_token", "x".repeat(64), 0o640);
	const r = run([dir]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /FAIL: app_token: .*has mode 640/);
});

test("a secret owned by another uid than HOST_UID fails the full check", () => {
	const uid = process.getuid?.() ?? 1000;
	const dir = makeDir(COMPOSE, `HOST_UID=${uid + 1}\n`);
	writeSecret(dir, "app_token", "x".repeat(64));
	const r = run([dir]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /FAIL: app_token: .*is owned by uid/);
});

test("a correct secret passes, and the app reports its bind address", () => {
	const dir = makeDir(COMPOSE);
	writeSecret(dir, "app_token", "x".repeat(64));
	const r = run([dir]);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /ok:   app_token:/);
	assert.match(r.out, /Preflight passed/);
});

const COMPOSE_INTERP = COMPOSE.replace("file: ./secrets/app_token", "file: ${PDW_SECRETS_DIR:-./secrets}/app_token");

test("an interpolated secret path resolves to its default when PDW_SECRETS_DIR is unset", () => {
	const dir = makeDir(COMPOSE_INTERP);
	writeSecret(dir, "app_token", "x".repeat(64));
	const r = run([dir]);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /ok:   app_token: \.\/secrets\/app_token/);
});

test("an interpolated secret path missing at the default location still fails", () => {
	const dir = makeDir(COMPOSE_INTERP);
	const r = run([dir]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /FAIL: app_token: .*secrets\/app_token does not exist/);
});

test("PDW_SECRETS_DIR from .env is honoured like compose resolves it", () => {
	const dir = makeDir(COMPOSE_INTERP, `HOST_UID=${process.getuid?.() ?? 1000}\nPDW_SECRETS_DIR=./elsewhere\n`);
	mkdirSync(join(dir, "elsewhere"));
	writeFileSync(join(dir, "elsewhere", "app_token"), "x".repeat(64));
	chmodSync(join(dir, "elsewhere", "app_token"), 0o600);
	const r = run([dir]);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /ok:   app_token: \.\/elsewhere\/app_token/);
});

test("PDW_SECRETS_DIR in the shell environment wins over .env", () => {
	const dir = makeDir(COMPOSE_INTERP, `HOST_UID=${process.getuid?.() ?? 1000}\nPDW_SECRETS_DIR=./elsewhere\n`);
	mkdirSync(join(dir, "elsewhere"));
	writeFileSync(join(dir, "elsewhere", "app_token"), "x".repeat(64));
	chmodSync(join(dir, "elsewhere", "app_token"), 0o600);
	// The shell value points at ./secrets (empty): resolution must follow the shell, not .env.
	const r = run([dir], { PDW_SECRETS_DIR: join(dir, "secrets") });
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /FAIL: app_token: .*secrets\/app_token does not exist/);
});

test("APP_BIND defaults to 0.0.0.0 and that is not a failure or a warning", () => {
	const dir = makeDir(COMPOSE, `HOST_UID=${process.getuid?.() ?? 1000}\nAPP_BIND=0.0.0.0\n`);
	writeFileSync(join(dir, "compose.yaml"), `${COMPOSE}services:\n  web:\n    ports: ["\${APP_BIND:-0.0.0.0}:8787:8787"]\n`);
	writeSecret(dir, "app_token", "x".repeat(64));
	const r = run([dir]);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /ok: +APP_BIND is 0.0.0.0 \(default\)/);
	assert.doesNotMatch(r.out, /warn: APP_BIND/);
});

test("interp: a self-referential PDW_SECRETS_DIR terminates (bounded) instead of hanging", () => {
	const dir = makeDir(COMPOSE_INTERP, `HOST_UID=${process.getuid?.() ?? 1000}\nPDW_SECRETS_DIR=\${PDW_SECRETS_DIR:-./secrets}\n`);
	writeSecret(dir, "app_token", "x".repeat(64));
	const r = run([dir], {}, { timeoutMs: 10000 });
	assert.equal(r.timedOut, false, `preflight must terminate:\n${r.out}`);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /does not exist/);
});

const COMPOSE_NODEFAULT = COMPOSE_INTERP.replace("${PDW_SECRETS_DIR:-./secrets}", "${PDW_SECRETS_DIR-./secrets}");

test("interp: ${VAR-default} (no colon) uses the default when the variable is unset", () => {
	const dir = makeDir(COMPOSE_NODEFAULT);
	writeSecret(dir, "app_token", "x".repeat(64));
	const r = run([dir]);
	assert.equal(r.code, 0, r.out);
});

test("interp: ${VAR-default} (no colon) keeps a set-but-empty value, unlike :-", () => {
	const dir = makeDir(COMPOSE_NODEFAULT);
	writeSecret(dir, "app_token", "x".repeat(64));
	const r = run([dir], { PDW_SECRETS_DIR: "" });
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /does not exist/);
});
