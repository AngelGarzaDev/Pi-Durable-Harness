# Bug: github_push from a remote SSH checkout bypasses the folder's ssh-<host> enablement

- **Status: fixed
- **Reported:** 2026-12-17 by agent_a (whole-codebase bug hunt BH2)
- **Severity:** medium — with folder Allow-always on, a push can run a command on a host the folder never enabled SSH access to, silently
- **Area:** `src/git/push-approval.ts`, `src/git/git-push.ts`, harness wiring (`src/agent/harness.ts`), portal exec (`src/secrets/portal.ts`)

## Symptom

The per-folder switch that enables an `ssh-<host>` server gates the model's `remote_exec` tools for that host (disabled servers are stubbed out per chat). But `github_push` with `host`/`remotePath` never checks that switch: it checks only the folder's GitHub-token grant, bundles on the named host via the app's own portal exec, and — when the folder's Allow-always (`pushWithoutAsking`) is on — pushes to a non-main branch with no approval card. A folder that has SSH to that host switched off can still have the model bundle (and silently push) from a checkout there.

## Evidence

- `src/git/push-approval.ts:71` checks only the GitHub-token folder grant; `:96` Allow-always (non-main) skips the card.
- `src/git/git-push.ts:75-88` validates only host/path format (`checkRemoteSource`), then bundles via the injected `remoteBundle`.
- Harness wiring `src/agent/harness.ts:157` calls `PortalStore.runExec`, which checks only that the host is configured (no folder enablement).
- Contrast: `remote_exec` tools are removed per chat via `applySettings` stubs when the folder has not enabled `ssh-<host>` (folder `enabledMcp`/`disabledMcp` via `mcpDisabledFor`, `src/folders/workspace-config.ts:45`).
- The tool description (`push-approval.ts:61-64`) frames the host path as reachable through "the ssh-<host> remote_exec tools", implying that enablement is the gate.

## Cause / open suspects

The remote-bundle path was added behind the portal exec without reusing the folder's ssh-<host> enablement predicate that gates the equivalent model tools.

## Verification plan

Extension test: with `ssh-<host>` disabled for the chat's folder, a `github_push` propose with that host is refused naming the switch, and `remoteBundle` is never called; with it enabled, behaviour is unchanged. No schema/CLI/endpoint change — a refusal path plus one wiring predicate.

## Resolution

Fixed: githubPushExtension takes a 5th callback remoteAllowed(conversationId, host) (default allows, for existing callers/tests). When host is given and the callback refuses, the tool returns an error naming the ssh-<host> switch before proposing or pushing — checked on both the propose and wake paths (args replay on wake), so the folder Allow-always exception cannot silently push from a host the folder has not enabled. The harness wires the predicate from the same source that gates the ssh-<host> remote_exec tools: !mcpDisabledFor(loadWorkspaceConfigs(dataDir)[folderOf(id)], ["ssh-"+host]).includes(...). Tool description updated. Tests: tests/push-approval.test.ts — refused host never calls remoteBundle and pushes nothing (including with Allow always on a non-main branch); enabled-host remote tests unchanged. 18/18 pass, typecheck clean.
