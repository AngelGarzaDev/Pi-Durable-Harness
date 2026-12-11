// Phase 6 short updater (scripts/update.sh): stubbed docker/cosign on PATH (no real Docker needed).
// The script must back up volumes, pull, verify each image's cosign signature by digest, bring the
// stack up waiting for health, and print previous digests; a failed verification must stop it before
// anything is recreated, and --dry-run must run no Docker/cosign commands at all.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(repoRoot, "scripts/update.sh");

type Fixture = { root: string; log: string; run: (args: string[], extra?: Record<string, string>) => { status: number | null; out: string }; calls: () => string };

function fixture(): Fixture {
	const root = mkdtempSync(join(tmpdir(), "pdw-update-"));
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	const log = join(root, "calls.log");
	writeFileSync(log, "");
	const docker = `#!/bin/sh
echo "docker $@" >> "$STUB_LOG"
case "$*" in
  *"image inspect"*) echo "ghcr.io/test/img@sha256:deadbeefcafe" ;;
esac
exit 0
`;
	const cosign = `#!/bin/sh
echo "cosign $@" >> "$STUB_LOG"
[ "$COSIGN_FAIL" = "1" ] && exit 1
exit 0
`;
	for (const [name, body] of [["docker", docker], ["cosign", cosign]] as const) {
		const p = join(bin, name);
		writeFileSync(p, body);
		chmodSync(p, 0o755);
	}
	const envFile = join(root, ".env");
	writeFileSync(envFile, "");
	const run: Fixture["run"] = (args, extra = {}) => {
		const r = spawnSync("bash", [SCRIPT, ...args], {
			encoding: "utf8",
			timeout: 60_000,
			env: {
				...process.env,
				PATH: `${bin}:${process.env.PATH ?? ""}`,
				STUB_LOG: log,
				PDW_PROJECT: "testproj",
				PDW_ENV_FILE: envFile,
				PDW_IMAGE_PREFIX: "ghcr.io/test",
				PDW_TAG: "stable",
				PDW_UPDATE_BACKUP_DIR: join(root, "backups"),
				...extra,
			},
		});
		return { status: r.status, out: `${r.stdout}\n${r.stderr}` };
	};
	return { root, log, run, calls: () => readFileSync(log, "utf8") };
}

describe("Phase 6 short scripts/update.sh (stubbed docker/cosign)", () => {
	it("dry-run prints the plan and runs no Docker or cosign commands", () => {
		const fx = fixture();
		const res = fx.run(["--dry-run"]);
		assert.equal(res.status, 0, res.out);
		assert.match(res.out, /docker pull ghcr\.io\/test\/app:stable/, "dry-run shows the pulls");
		assert.match(res.out, /cosign verify/, "dry-run shows signature verification");
		assert.match(res.out, /up -d --wait/, "dry-run shows the health-gated recreate");
		assert.equal(fx.calls(), "", "no stubbed binary was executed");
		assert.equal(existsSync(join(fx.root, "backups")), true, "backup dir is prepared");
	});

	it("backs up volumes, pulls, verifies every image by digest, then recreates and prints previous digests", () => {
		const fx = fixture();
		const res = fx.run([]);
		assert.equal(res.status, 0, res.out);
		const calls = fx.calls();
		// Backup before the per-service pulls/verify; verify before recreate.
		const backupAt = calls.indexOf("czf /backup/testproj_app-data-");
		const verifyAt = calls.indexOf("cosign verify");
		const upAt = calls.indexOf("up -d --wait");
		assert.ok(backupAt > 0, "app-data volume is backed up");
		assert.ok(calls.includes("czf /backup/testproj_workspace-"), "workspace volume is backed up");
		assert.ok(verifyAt > backupAt, "verification happens after backup/pulls");
		assert.ok(upAt > verifyAt, "recreate happens only after verification");
		for (const svc of ["app", "runner", "browser", "egress"]) {
			assert.ok(calls.includes(`pull ghcr.io/test/${svc}:stable`) || calls.includes(`pull -q ghcr.io/test/${svc}:stable`), `${svc} pulled`);
			assert.ok(calls.includes(`cosign verify`) && calls.includes("ghcr.io/test/img@sha256:deadbeefcafe"), "verified by digest");
			assert.match(res.out, new RegExp(`${svc}: ghcr\\.io/test/img@sha256:deadbeefcafe`), `previous digest printed for ${svc}`);
		}
		assert.equal((calls.match(/cosign verify/g) ?? []).length, 4, "all four stack images verified");
	});

	it("refuses to recreate anything when signature verification fails", () => {
		const fx = fixture();
		const res = fx.run([], { COSIGN_FAIL: "1" });
		assert.notEqual(res.status, 0, res.out);
		assert.match(res.out, /signature verification FAILED/, "failure is reported");
		assert.doesNotMatch(fx.calls(), /up -d/, "nothing was recreated");
	});

	it("PDW_WITH_ANDROID=1 also pulls and verifies runner-android", () => {
		const fx = fixture();
		const res = fx.run([], { PDW_WITH_ANDROID: "1" });
		assert.equal(res.status, 0, res.out);
		assert.ok(fx.calls().includes("ghcr.io/test/runner-android:stable"), "runner-android pulled");
		assert.equal((fx.calls().match(/cosign verify/g) ?? []).length, 5, "five images verified");
	});
});
