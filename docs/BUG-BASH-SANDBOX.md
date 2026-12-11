# Bug report: bash unavailable with Orchestrator off in the project folder

Date: 2026-12-05
Reported by: agent_b (in the pi-durable-web chat, folder `durable-web`)

## Summary
With Orchestrator off, every bash call in the project folder is refused,
even for plain commands run inside that folder (e.g. `git status`, `npm test`).

## Steps to reproduce
1. Open a chat scoped to `/workspace/durable-web` with Orchestrator off.
2. Run any bash command, e.g. `cd /workspace/durable-web && git status -sb`.
3. The tool returns an error and the command never runs.

## Actual result
```
bash is unavailable in this folder: the sandbox (bwrap) is not available in the runner.
Turn on Orchestrator for this folder, or ask the operator to enable the sandbox.
```

## Expected result
Bash should still run inside the project folder with Orchestrator off.
Orchestrator off should confine bash to the project folder, not disable it.
Only operations that need Orchestrator (outside the folder) should be refused.

## Impact
- Cannot run `npm run typecheck && npm test` in the confined chat.
- Cannot run git (status/commit/push) there; work on `agent/b-folder-delete`
  (folder deletion: code + tests + docs) stayed uncommitted and unverified.
- The user confirmed this is a bug and will grant Orchestrator access as a
  workaround while it is fixed.

## Notes
- Earlier the same refusal blocked the whole folder-delete task; remote_exec
  on truenas was not a workaround (no repo/docker there).
- No files outside `/workspace/durable-web` were touched while reporting this.

## Resolution (2026-12-05, agent_b, branch agent/b-bwrap-fix)
User decision: keep fail-closed, fix deployment (Option 1). No unsandboxed fallback.
- `runner/sandbox.ts`: sandbox argv now uses `--unshare-user-try` — a user namespace if the host allows it, otherwise bwrap continues without one and relies on the container's CAP_SYS_ADMIN.
- `compose.yaml` and `deploy/production/compose.yaml`: runner gets `cap_add: [SYS_ADMIN]`; prod also gets `seccomp=unconfined` (previously missing).
- The startup probe still fails closed if neither userns nor CAP_SYS_ADMIN is available, so confined bash is refused only when no sandbox can actually run.
- Verified: typecheck clean; npm test 616 tests, 603 pass, 0 fail, 13 skipped.
- Still to confirm after merge: redeploy dev stack and run a confined bash command. If the non-root runner user does not get SYS_ADMIN on this host, the operator must allow unprivileged user namespaces on the host instead.

## Addendum (2026-12-05, agent_b): cap_add alone was not enough — file cap on bwrap
After the README redeploy (`git pull`, `docker compose up -d --build`) on TrueNAS, confined bash was still refused.
Host evidence (runner container, uid 3013):
- `CapBnd: 0000000000200000` — SYS_ADMIN (bit 21) is in the bounding set, so the compose change had applied.
- `CapEff/CapPrm/CapInh/CapAmb: 0` in `/proc/1/status` (the runner server itself) and in exec'd processes.
- Manual probe argv: `bwrap: Creating new namespace failed: Permission denied`, exit 1.
Reason: `cap_add` sets the bounding set, but exec of a plain binary by a non-root user clears the permitted set;
with no ambient capabilities and no file capability on bwrap, bwrap starts with neither userns (host blocks it)
nor effective SYS_ADMIN. Fix: the runner image now runs `setcap 'cap_sys_admin+ep' /usr/bin/bwrap` at build time
(installs `libcap2-bin` for setcap/getcap; `getcap` output is printed in the build log). Only bwrap gets the
capability — node, the runner server, and in-sandbox commands do not. Bounded by cap_add as before.
Pinned by tests/runner-image.test.ts (Dockerfile setcap line + compose cap_add).
Still to confirm: rebuild + redeploy dev (and prod if used), then a confined bash command in this folder.
If bwrap still gets Permission denied after the file cap, the remaining suspect is AppArmor/SELinux on the host
denying SYS_ADMIN inside the container; the host-side alternative is then to allow unprivileged user namespaces
(e.g. `kernel.apparmor_restrict_unprivileged_userns=0` on Debian/TrueNAS), keeping the sandbox fail-closed.

## Addendum 2 (2026-12-06, agent_b): file cap is a dead end — AppArmor docker-default is the blocker; apparmor=unconfined fixes it
After the PR #107 redeploy, confined bash was still refused even though `getcap /usr/bin/bwrap` showed
`cap_sys_admin=ep` (new image running). One-off containers on TrueNAS isolated it:
- With `--cap-add SYS_ADMIN` + `apparmor=unconfined`: bwrap died `Unexpected capabilities but not setuid,
  old file caps config?` — bwrap refuses a non-setuid binary with effective caps. The file-cap approach
  cannot work for bwrap (and compose's `no-new-privileges:true` would block the cap anyway).
- Without `--cap-add`: `exec: bwrap: Operation not permitted` — exec of the file-cap binary fails when
  SYS_ADMIN is not in the bounding set, which confounded the userns test.
- `docker inspect` confirmed AppArmorProfile `docker-default` for the runner (SecurityOpt only
  no-new-privileges + seccomp=unconfined; Docker applies docker-default automatically), and aa-status
  listed the runner under docker-default. That profile blocks namespace creation for container processes.
- Proof: one-off container with a cap-free bwrap copy (`cp` to /tmp + `setcap -r`; `getcap` prints
  nothing) + `apparmor=unconfined` + `seccomp=unconfined` and the probe argv printed `sandbox-ok`.
  The user-namespace path (`--unshare-user-try`) works once AppArmor is out of the way.
Fix (branch agent/b-bwrap-apparmor, implemented 2026-12-06, pending test/commit while Orchestrator off):
runner `security_opt` in compose.yaml + deploy/production/compose.yaml adds `apparmor=unconfined`;
`cap_add: [SYS_ADMIN]` and the Dockerfile setcap/libcap2-bin are removed. The runner keeps non-root,
cap_drop ALL, no-new-privileges, read-only rootfs and no credentials; the sandbox argv and fail-closed
probe are unchanged. Still to confirm: typecheck + suite, PR/merge, redeploy, confined bash check.

## Addendum 3 (2026-12-06, agent_b): sandbox fixed, but confined+internet bash crashed the runner handler (tmpdir not imported)
After the BW5 redeploy the probe passed, but bash with Orchestrator off returned
"runner closed the connection before the command finished" instead of running. Runner log:
`ReferenceError: tmpdir is not defined at egressSetup (/app/runner/server.ts:309:30) at runSandboxed (:323) at handleExec (:366)`.
runner/server.ts used `tmpdir()` in egressSetup() with no `node:os` import. It had never been reached in
production because the sandbox probe failed first; it runs only for confined chats with internet on,
and this folder has internet on. Missed because tsconfig.json includes only src/ (runner/ is never
typechecked) and no test covered egressSetup. Fix (branch agent/b-bwrap-tmpdir): add the import, plus
a regression test in tests/runner-confine.test.ts (confined + internet:true). Still to confirm:
typecheck + suite (needs Orchestrator on — this chat's bash still runs on the pre-fix runner, so it
crashes), PR/merge, redeploy, confined bash check.

## Addendum 4 (2026-12-11, agent_v_alpha): Phase 5 shipped seccomp profile broke prod again — caps-gated entry + conditional clone
After the simplification merge (#307/#310/#313/#314) TrueNAS prod (8787) was up (healthz ok) but every chat failed with
"Could not create that folder on the runner" / "bash is unavailable: the sandbox (bwrap) is not available in the runner."
Root cause, reproduced on htpc with non-privileged `cap_drop ALL` one-off containers running the runner probe argv:
the shipped `deploy/seccomp-runner.json` is Docker's default profile verbatim. Its mount/clone/unshare entry carries
`"includes": {"caps": ["CAP_SYS_ADMIN"]}` — Docker only loads caps-gated entries when the container has the cap, and the
runner has none, so `mount` returned EPERM (strace-verified) and namespace creation failed. Its two conditional `clone`
entries (SCMP_CMP_MASKED_EQ on the namespace-flag mask, excluded for CAP_SYS_ADMIN) likewise allow clone only without
namespace flags. Phase 5's earlier verification ran privileged test containers (seccomp bypassed), so this was missed;
pre-merge prod survived on `seccomp=unconfined`. Matrix on htpc: shipped profile FAIL, Docker default FAIL,
`seccomp=unconfined` PASS, fixed profile PASS (probe + node + child processes + git inside the sandbox).
Fix (branch agent/v-seccomp-fix): ungate the mount entry (delete `includes.caps`), delete the two conditional clone
entries, keep the clone3 ERRNO entry (allowing clone3 broke glibc fork in the matrix — it falls back to clone()).
Pinned by tests/runner-image.test.ts. Immediate operator unblock on the broken merge: `PDW_SECCOMP=unconfined` in the
prod env file + recreate only the runner (apparmor=unconfined stays), per docs/PRODUCTION.md.
