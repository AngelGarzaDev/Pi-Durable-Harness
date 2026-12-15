// Phase 6 short updater (scripts/update.sh): stubbed docker/cosign on PATH (no real Docker needed).
// Cards 1A+1B (Report 3 bugs 1,2,8,9): the script resolves PDW_PROJECT/PREFIX/TAG from the env file
// compose uses, pulls + cosign-verifies every image by digest BEFORE the app image touches a backup,
// stops app+runner around the volume tar, holds a flock, and rolls back to :previous on a failed
// health wait. A failed verification must stop it before anything is backed up or recreated, and
// --dry-run must run no Docker/cosign/lock/stop commands at all (log only).
// Cards J1+J2 (#375 bug J): digest_of is service-aware (matches ${PREFIX}/<svc>, docker.io-normalized,
// never the first RepoDigests entry — the stub lists a wrong-repo decoy FIRST) and rollback is
// per-service: core app+runner(+runner-android when enabled) must have a true previous digest or no
// rollback recreate is attempted (S4), while a missing peripheral keeps its just-pulled new digest
// re-tagged to :previous with a PARTIAL log (S3). S2 is the all-previous-digests rollback as before.
// Stub knobs: NO_PREV_FOR=<svc[,svc]> (no previous digest for those services), DOCKER_IO=1 (emit
// docker.io/<repo> form) or DOCKER_IO=library (emit docker.io/library/<svc> form); the stub is
// stateful — a service's NEW digest is only reported after that service has been pulled.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(repoRoot, "scripts/update.sh");
// Per-service digests the stub reports for RepoDigests (Card J1): PREV before a pull, NEW after.
const PREV_DIGESTS: Record<string, string> = {
	app: "sha256:aaaa1111aaaa",
	runner: "sha256:bbbb1111bbbb",
	browser: "sha256:cccc1111cccc",
	egress: "sha256:dddd1111dddd",
	"runner-android": "sha256:eeee1111eeee",
};
const NEW_DIGESTS: Record<string, string> = {
	app: "sha256:aaaa2222aaaa",
	runner: "sha256:bbbb2222bbbb",
	browser: "sha256:cccc2222cccc",
	egress: "sha256:dddd2222dddd",
	"runner-android": "sha256:eeee2222eeee",
};
const DECOY_DIGEST = "sha256:9999dead9999";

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
  *"image inspect"*)
    for ref do :; done
    repo=\${ref%%@*}
    svc=\${repo##*/}
    svc=\${svc%%:*}
    case "$repo" in */*) repo="\${repo%/*}/$svc" ;; *) repo="$svc" ;; esac
    case "$svc" in
      app) prev="sha256:aaaa1111aaaa"; new="sha256:aaaa2222aaaa" ;;
      runner) prev="sha256:bbbb1111bbbb"; new="sha256:bbbb2222bbbb" ;;
      browser) prev="sha256:cccc1111cccc"; new="sha256:cccc2222cccc" ;;
      egress) prev="sha256:dddd1111dddd"; new="sha256:dddd2222dddd" ;;
      runner-android) prev="sha256:eeee1111eeee"; new="sha256:eeee2222eeee" ;;
      *) prev="sha256:111111111111"; new="sha256:222222222222" ;;
    esac
    decoy="ghcr.io/wrong/$svc@sha256:9999dead9999"
    correct_repo="$repo"
    if [ "$DOCKER_IO" = "library" ]; then correct_repo="docker.io/library/$svc";
    elif [ "$DOCKER_IO" = "1" ]; then correct_repo="docker.io/$repo"; fi
    if [ -f "$STUB_STATE/pulled-$svc" ]; then
      echo "$decoy"
      echo "$correct_repo@$new"
    else
      noprev=$(printf '%s' "$NO_PREV_FOR" | tr ',' ' ')
      case " $noprev " in
        *" $svc "*) echo "$decoy" ;;
        *) echo "$decoy"; echo "$correct_repo@$prev" ;;
      esac
    fi
    ;;
  "pull "*)
    for ref do :; done
    repo=\${ref%%@*}
    svc=\${repo##*/}
    svc=\${svc%%:*}
    touch "$STUB_STATE/pulled-$svc"
    ;;
  *"czf /backup"*) [ "$FAIL_BACKUP" = "1" ] && exit 1 ;;
  *"up -d --wait"*)
    [ "$FAIL_ALL_UP" = "1" ] && exit 1
    if [ "$FAIL_FIRST_UP" = "1" ] && [ ! -f "$STUB_STATE/first-up-failed" ]; then touch "$STUB_STATE/first-up-failed"; exit 1; fi
    ;;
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
	mkdirSync(join(root, "state"), { recursive: true });
	const run: Fixture["run"] = (args, extra = {}) => {
		// An extra value of "" deletes the variable (how a test unsets a fixture default, e.g. the
		// shell PDW_IMAGE_PREFIX, so only the env file can supply it).
		const env: Record<string, string | undefined> = {
			...process.env,
			PATH: `${bin}:${process.env.PATH ?? ""}`,
			STUB_LOG: log,
			STUB_STATE: join(root, "state"),
			PDW_PROJECT: "testproj",
			PDW_ENV_FILE: envFile,
			PDW_IMAGE_PREFIX: "ghcr.io/test",
			PDW_TAG: "stable",
			PDW_UPDATE_BACKUP_DIR: join(root, "backups"),
			...extra,
		};
		for (const [k, v] of Object.entries(extra)) if (v === "") delete env[k];
		const r = spawnSync("bash", [SCRIPT, ...args], { encoding: "utf8", timeout: 60_000, env });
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
		// Card 1B: dry-run logs the lock, the quiesce stop and the rollback commands without running them.
		assert.match(res.out, /flock/, "dry-run shows the single-instance lock");
		assert.match(res.out, /stop app runner/, "dry-run shows stopping app+runner around the backup");
		assert.match(res.out, /docker tag.*:previous/, "dry-run shows the rollback re-tag");
		assert.match(res.out, /PDW_TAG=previous/, "dry-run shows the rollback recreate tag");
		assert.equal(fx.calls(), "", "no stubbed binary was executed");
		assert.equal(existsSync(join(fx.root, "backups", ".update.lock")), false, "dry-run takes no flock");
		assert.equal(existsSync(join(fx.root, "backups", ".update.lockdir")), false, "dry-run takes no mkdir lock");
		assert.equal(existsSync(join(fx.root, "backups")), true, "backup dir is prepared");
	});

	it("backs up volumes, pulls, verifies every image by digest, then recreates and prints previous digests", () => {
		const fx = fixture();
		const res = fx.run([]);
		assert.equal(res.status, 0, res.out);
		const calls = fx.calls();
		// Card 1A ordering pin flipped deliberately: verify-before-backup (bug 2) — the app image must
		// be pulled + cosign-verified by digest before it is used for the backup tar. Card 1B: app+runner
		// are stopped before the tar so volumes are not backed up live (bug 8).
		const backupAt = calls.indexOf("czf /backup/testproj_app-data-");
		const verifyAt = calls.indexOf("cosign verify");
		const stopAt = calls.indexOf("stop app runner");
		const upAt = calls.indexOf("up -d --wait");
		assert.ok(backupAt > 0, "app-data volume is backed up");
		assert.ok(calls.includes("czf /backup/testproj_workspace-"), "workspace volume is backed up");
		assert.ok(verifyAt > 0 && backupAt > verifyAt, "verification happens before any backup use of the app image");
		assert.ok(stopAt > verifyAt && backupAt > stopAt, "app+runner stopped after verify, before the volume tar");
		assert.ok(upAt > backupAt, "recreate happens only after verification and backup");
		for (const svc of ["app", "runner", "browser", "egress"]) {
			assert.ok(calls.includes(`pull ghcr.io/test/${svc}:stable`) || calls.includes(`pull -q ghcr.io/test/${svc}:stable`), `${svc} pulled`);
			// Card J1: the verified/printed digests are this service's own (PREV before the pull,
			// NEW after it), never the wrong-repo decoy the stub lists first in RepoDigests.
			assert.ok(calls.includes(`cosign verify`) && calls.includes(`ghcr.io/test/${svc}@${NEW_DIGESTS[svc]}`), `${svc} verified by its just-pulled digest`);
			assert.match(res.out, new RegExp(`${svc}: ghcr\\.io/test/${svc}@sha256:[a-z0-9]+`), `previous digest printed for ${svc}`);
			assert.ok(res.out.includes(`${svc}: ghcr.io/test/${svc}@${PREV_DIGESTS[svc]}`), `true previous digest printed for ${svc}`);
		}
		assert.ok(!res.out.includes(DECOY_DIGEST) && !calls.includes(DECOY_DIGEST), "wrong-repo decoy digest (listed first) is never picked");
		assert.equal((calls.match(/cosign verify/g) ?? []).length, 4, "all four stack images verified");
	});

	it("refuses to back up or recreate anything when signature verification fails", () => {
		const fx = fixture();
		const res = fx.run([], { COSIGN_FAIL: "1" });
		assert.notEqual(res.status, 0, res.out);
		assert.match(res.out, /signature verification FAILED/, "failure is reported");
		// Card 1A: verification is first, so a failure stops the script before the stop/backup/recreate.
		assert.doesNotMatch(fx.calls(), /czf \/backup/, "no backup ran with the unverified app image");
		assert.doesNotMatch(fx.calls(), /stop app runner/, "stack was not stopped");
		assert.doesNotMatch(fx.calls(), /up -d/, "nothing was recreated");
	});

	it("env-file values are authoritative: a disagreeing shell value dies naming key and both values", () => {
		const fx = fixture();
		writeFileSync(join(fx.root, ".env"), "PDW_IMAGE_PREFIX=ghcr.io/from-file\n");
		// Fixture shell sets PDW_IMAGE_PREFIX=ghcr.io/test, which disagrees with the env file (bug 1).
		const res = fx.run([]);
		assert.notEqual(res.status, 0, res.out);
		assert.match(res.out, /PDW_IMAGE_PREFIX mismatch/, "mismatch names the key");
		assert.ok(res.out.includes("ghcr.io/test"), "mismatch names the shell value");
		assert.ok(res.out.includes("ghcr.io/from-file"), "mismatch names the env-file value");
		assert.equal(fx.calls(), "", "dies before any docker/cosign command");
	});

	it("uses the env-file prefix/tag/project when the shell does not set them (quotes/comments/other keys ignored)", () => {
		const fx = fixture();
		writeFileSync(
			join(fx.root, ".env"),
			"# PDW_TAG=commented-out\n\nOTHER_KEY=ignored\nPDW_PROJECT=testproj\nPDW_IMAGE_PREFIX=\"ghcr.io/from-file\"\nPDW_TAG='filetag'\n",
		);
		const res = fx.run([], { PDW_IMAGE_PREFIX: "", PDW_TAG: "", PDW_PROJECT: "" });
		assert.equal(res.status, 0, res.out);
		const calls = fx.calls();
		assert.ok(calls.includes("pull ghcr.io/from-file/app:filetag"), "env-file prefix+tag used for pulls (quotes stripped)");
		assert.ok(calls.includes("czf /backup/testproj_app-data-"), "env-file project used for volume names");
		assert.ok(!calls.includes("commented-out"), "commented env lines are ignored");
	});

	it("S2: health-wait failure with every previous digest re-tags true previous digests to :previous and recreates once, exiting nonzero", () => {
		const fx = fixture();
		const res = fx.run([], { FAIL_FIRST_UP: "1" });
		assert.notEqual(res.status, 0, res.out);
		assert.match(res.out, /rolling back/, "rollback is logged clearly");
		assert.match(res.out, /PDW_TAG=previous/, "rollback recreate uses PDW_TAG=previous");
		assert.doesNotMatch(res.out, /PARTIAL/, "no keeping-new peripheral when every previous digest exists");
		const calls = fx.calls();
		for (const svc of ["app", "runner", "browser", "egress"]) {
			// Card J1+J2 (S2): each service is re-tagged from its OWN true previous digest.
			assert.ok(calls.includes(`docker tag ghcr.io/test/${svc}@${PREV_DIGESTS[svc]} ghcr.io/test/${svc}:previous`), `${svc} true previous digest re-tagged to :previous`);
			assert.ok(!calls.includes(`docker tag ghcr.io/test/${svc}@${NEW_DIGESTS[svc]} ghcr.io/test/${svc}:previous`), `${svc} is not keeping its new digest`);
		}
		assert.ok(!calls.includes(DECOY_DIGEST), "wrong-repo decoy digest is never re-tagged");
		assert.equal((calls.match(/up -d --wait/g) ?? []).length, 2, "recreated exactly once after the failed health wait");
		assert.ok(calls.lastIndexOf("up -d --wait") > calls.indexOf(":previous"), "rollback recreate runs after the re-tags");
	});

	it("S3: a peripheral with no previous digest keeps its new image (PARTIAL) and rollback still recreates the core", () => {
		for (const missing of ["browser", "egress"]) {
			const fx = fixture();
			const res = fx.run([], { FAIL_FIRST_UP: "1", NO_PREV_FOR: missing });
			assert.notEqual(res.status, 0, res.out);
			assert.match(res.out, new RegExp(`PARTIAL: ${missing} has no previous digest; keeping new image`), `${missing} keeping-new is logged PARTIAL`);
			assert.match(res.out, /PARTIAL rollback succeeded/, "partial rollback recreate is logged");
			assert.match(res.out, /PDW_TAG=previous/, "rollback recreate uses PDW_TAG=previous");
			const calls = fx.calls();
			assert.ok(calls.includes(`docker tag ghcr.io/test/${missing}@${NEW_DIGESTS[missing]} ghcr.io/test/${missing}:previous`), `${missing} just-pulled digest re-tagged to :previous (keeping-new)`);
			for (const svc of ["app", "runner", "browser", "egress"]) {
				if (svc === missing) continue;
				assert.ok(calls.includes(`docker tag ghcr.io/test/${svc}@${PREV_DIGESTS[svc]} ghcr.io/test/${svc}:previous`), `${svc} rolled back to its true previous digest`);
			}
			assert.equal((calls.match(/up -d --wait/g) ?? []).length, 2, "rollback recreate still happens despite the missing peripheral previous digest");
		}
	});

	it("S3 with signatures waived: NEW[] is still captured so a missing peripheral keeps its new image", () => {
		const fx = fixture();
		const res = fx.run([], { FAIL_FIRST_UP: "1", NO_PREV_FOR: "browser", PDW_REQUIRE_SIGNATURES: "0" });
		assert.notEqual(res.status, 0, res.out);
		assert.match(res.out, /PARTIAL: browser has no previous digest; keeping new image/, "keeping-new works without cosign");
		const calls = fx.calls();
		assert.doesNotMatch(calls, /cosign verify/, "no verification ran (signatures waived)");
		assert.ok(calls.includes(`docker tag ghcr.io/test/browser@${NEW_DIGESTS.browser} ghcr.io/test/browser:previous`), "browser just-pulled digest re-tagged from NEW[]");
		assert.ok(calls.includes(`docker tag ghcr.io/test/app@${PREV_DIGESTS.app} ghcr.io/test/app:previous`), "app rolled back to its true previous digest");
		assert.equal((calls.match(/up -d --wait/g) ?? []).length, 2, "rollback recreate still happens");
	});

	it("S4: a core service with no previous digest is FATAL — no rollback recreate is attempted", () => {
		for (const missing of ["app", "runner"]) {
			const fx = fixture();
			const res = fx.run([], { FAIL_FIRST_UP: "1", NO_PREV_FOR: missing });
			assert.notEqual(res.status, 0, res.out);
			assert.match(res.out, new RegExp(`FATAL: cannot roll back core service\\(s\\) ${missing}: no true previous digest`), `${missing} core-missing fatal is logged`);
			assert.match(res.out, /no rollback recreate attempted/, "fatal log says no recreate was attempted");
			assert.doesNotMatch(res.out, /rollback succeeded/, "no rollback success is claimed");
			const calls = fx.calls();
			assert.equal((calls.match(/up -d --wait/g) ?? []).length, 1, "only the failed update recreate ran; no rollback recreate attempted");
			assert.doesNotMatch(calls, /docker tag/, "no :previous re-tagging happens on the fatal core-missing path");
		}
		// runner-android is core only when enabled (PDW_WITH_ANDROID=1 puts it in SERVICES).
		const fx = fixture();
		const res = fx.run([], { FAIL_FIRST_UP: "1", NO_PREV_FOR: "runner-android", PDW_WITH_ANDROID: "1" });
		assert.notEqual(res.status, 0, res.out);
		assert.match(res.out, /FATAL: cannot roll back core service\(s\) runner-android: no true previous digest/, "enabled runner-android is core");
		assert.equal((fx.calls().match(/up -d --wait/g) ?? []).length, 1, "no rollback recreate attempted for missing runner-android previous digest");
	});

	it("J1: docker.io-prefixed RepoDigests entries still match ${PREFIX}/<svc> per service", () => {
		const fx = fixture();
		const res = fx.run([], { DOCKER_IO: "1" });
		assert.equal(res.status, 0, res.out);
		const calls = fx.calls();
		for (const svc of ["app", "runner", "browser", "egress"]) {
			assert.ok(res.out.includes(`${svc}: docker.io/ghcr.io/test/${svc}@${PREV_DIGESTS[svc]}`), `${svc} previous digest matched despite docker.io/ prefix`);
			assert.ok(calls.includes(`docker.io/ghcr.io/test/${svc}@${NEW_DIGESTS[svc]}`), `${svc} verified by its docker.io-prefixed just-pulled digest`);
		}
		assert.ok(!res.out.includes(DECOY_DIGEST) && !calls.includes(DECOY_DIGEST), "decoy still never picked under DOCKER_IO");
		assert.equal((calls.match(/cosign verify/g) ?? []).length, 4, "all four stack images verified");
	});

	it("J1: docker.io/library/<svc> form matches the library/<svc> prefix", () => {
		const fx = fixture();
		const res = fx.run([], { DOCKER_IO: "library", PDW_IMAGE_PREFIX: "library" });
		assert.equal(res.status, 0, res.out);
		const calls = fx.calls();
		assert.ok(calls.includes("pull library/app:stable"), "library prefix used for pulls");
		for (const svc of ["app", "runner", "browser", "egress"]) {
			assert.ok(res.out.includes(`${svc}: docker.io/library/${svc}@${PREV_DIGESTS[svc]}`), `${svc} previous digest matched via docker.io/library form`);
		}
	});

	it("exits nonzero and says so when the rollback recreate also fails", () => {
		const fx = fixture();
		const res = fx.run([], { FAIL_ALL_UP: "1" });
		assert.notEqual(res.status, 0, res.out);
		assert.match(res.out, /rollback recreate also failed/, "double failure is reported");
		assert.equal((fx.calls().match(/up -d --wait/g) ?? []).length, 2, "update up and one rollback up attempted");
	});

	it("a backup failure after the stop restarts app+runner instead of leaving them stopped", () => {
		const fx = fixture();
		const res = fx.run([], { FAIL_BACKUP: "1" });
		assert.notEqual(res.status, 0, res.out);
		assert.match(res.out, /backup of .* failed/, "backup failure is reported");
		const calls = fx.calls();
		assert.ok(calls.indexOf("stop app runner") < calls.indexOf("czf /backup"), "volumes were quiesced before the tar");
		assert.ok(calls.indexOf("start app runner") > calls.indexOf("czf /backup"), "cleanup trap restarts app+runner after the failed backup");
		assert.doesNotMatch(calls, /up -d --wait/, "no recreate was attempted");
	});

	it("PDW_WITH_ANDROID=1 also pulls and verifies runner-android", () => {
		const fx = fixture();
		const res = fx.run([], { PDW_WITH_ANDROID: "1" });
		assert.equal(res.status, 0, res.out);
		assert.ok(fx.calls().includes("ghcr.io/test/runner-android:stable"), "runner-android pulled");
		assert.ok(fx.calls().includes(`ghcr.io/test/runner-android@${NEW_DIGESTS["runner-android"]}`), "runner-android verified by its own just-pulled digest");
		assert.ok(res.out.includes(`runner-android: ghcr.io/test/runner-android@${PREV_DIGESTS["runner-android"]}`), "runner-android true previous digest printed");
		assert.equal((fx.calls().match(/cosign verify/g) ?? []).length, 5, "five images verified");
	});
});
