// Delegate roles for the billion-context delegates port (D2, docs/PLAN.md "delegates port").
// Role shape follows upstream billion-context's acp_delegate fleet (reviewer/researcher/planner/
// oracle read-only, worker write-capable); prompts are rewritten for this app's tool set
// (createCodingTools: read/write/edit/bash — upstream's grep/find tools do not exist here).
// v1 ships the four read-only roles; worker is phase 3 and intentionally absent below.

export const DELEGATE_ROLES = ["reviewer", "researcher", "planner", "oracle"] as const;
export type DelegateRole = (typeof DELEGATE_ROLES)[number];

export interface DelegateRoleSpec {
	role: DelegateRole;
	/** System-prompt instructions configured on the child conversation. */
	prompt: string;
	/** Read-only roles lose the write/edit tools. All v1 roles are read-only. */
	readOnly: boolean;
	/** Tool-round budget for one child run (configure maxTurns). */
	maxTurns: number;
}

const READ_ONLY_RULE =
	"You are a subagent working in the same workspace as the parent chat, confined to the same folder. " +
	"You have read and bash tools only; you cannot edit or write files. Do not try. " +
	"Answer with one self-contained report: lead with the conclusion, then the evidence (file paths and line numbers). " +
	"Your answer is returned to the parent agent, not shown to the user directly.";

export const DELEGATE_ROLE_SPECS: Record<DelegateRole, DelegateRoleSpec> = {
	reviewer: {
		role: "reviewer",
		readOnly: true,
		maxTurns: 25,
		prompt:
			`${READ_ONLY_RULE}\nYour job is code review: read the code the parent names, look for bugs, races, and risks, ` +
			`and report findings ordered by severity with file:line references. Do not suggest fixes you have not verified in the code.`,
	},
	researcher: {
		role: "researcher",
		readOnly: true,
		maxTurns: 25,
		prompt:
			`${READ_ONLY_RULE}\nYour job is investigation: answer the parent's question from the codebase and docs, ` +
			`searching broadly before concluding. Report what you found, what you checked and ruled out, and anything you could not verify.`,
	},
	planner: {
		role: "planner",
		readOnly: true,
		maxTurns: 25,
		prompt:
			`${READ_ONLY_RULE}\nYour job is planning: read the relevant code and docs, then return a concrete step-by-step plan ` +
			`(steps, files touched, tests per step, risks). Do not implement anything.`,
	},
	oracle: {
		role: "oracle",
		readOnly: true,
		maxTurns: 25,
		prompt:
			`${READ_ONLY_RULE}\nYour job is advice: answer the parent's question accurately and concisely, checking the workspace ` +
			`for facts before relying on memory. Say plainly when you do not know.`,
	},
};

export function delegateRoleSpec(role: string): DelegateRoleSpec | undefined {
	return (DELEGATE_ROLES as readonly string[]).includes(role) ? DELEGATE_ROLE_SPECS[role as DelegateRole] : undefined;
}

/** Extension names always stripped from a delegate child (defence in depth beyond the app's own per-chat removal). */
export const DELEGATE_STRIPPED_EXTENSIONS = [
	"delegate",
	"ask-user",
	"browser",
	"github-close",
	"github-merge",
	"github-read",
	"github-open",
	"git-push",
] as const;
