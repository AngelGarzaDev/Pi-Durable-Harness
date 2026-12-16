// Shared push-branch rule: the one definition used by BOTH the app (src/git-policy.ts, the
// approval-gated push) and the runner (runner/git-bundle.ts / runner/server.ts, which makes the
// bundle). Pure, no I/O. Guarded by tests/shared-dedupe.test.ts.

// Only main and agent/<name>-<task> branches can be pushed (agent branches are for review before a
// merge to main, docs/agents/WORKFLOW.md). Tags, paths and other names are refused before a bundle is made.
export const PUSH_BRANCH = "main";
// Agent branches: agent/<name>-<task>. The bare pattern has no length cap (the GitHub PR helpers in
// src/github-write.ts / src/github-merge.ts validate the same naming for a PR head, where main is
// not allowed either); the PUSH rule below adds the cap.
export const AGENT_BRANCH = /^agent\/[a-z0-9]+(-[a-z0-9]+)+$/;
export const MAX_BRANCH_LENGTH = 80;

// The push rule, stricter form: main or an agent branch, at most 80 characters. This is the former
// src/git-policy.ts rule; the runner's copy lacked the cap, so unifying on this form TIGHTENS the
// runner: a >80-char agent branch that the runner bundle endpoint previously accepted is now refused
// there too (the app already refused it before asking for a bundle).
export function isPushBranch(name: unknown): boolean {
	return typeof name === "string" && name.length <= MAX_BRANCH_LENGTH && (name === PUSH_BRANCH || AGENT_BRANCH.test(name));
}

// Regex form of the same stricter rule, for callers that test a known string. The lookahead carries
// the 80-character cap so a plain .test() enforces the identical rule as isPushBranch.
export const PUSH_BRANCH_OK = /^(?=.{1,80}$)(main|agent\/[a-z0-9]+(-[a-z0-9]+)+)$/;
