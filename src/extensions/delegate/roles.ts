// Delegate roles for the billion-context delegates port (D2, docs/agents/PLAN.md "delegates port").
// Role shape follows upstream billion-context's acp_delegate fleet (reviewer/researcher/planner/
// oracle); prompts are rewritten for this app's tool set (createCodingTools: read/write/edit/bash).
// Permissions (owner request 2026-12-11): a child inherits the parent chat's tools and permissions
// exactly — Pi Durable copies the parent's agent into the task-owned child — except the `delegate`
// tool itself, so subagents cannot create subagents. Roles steer the job (review/research/plan/
// advise and report back), they no longer withhold tools.

export const DELEGATE_ROLES = ["reviewer", "researcher", "planner", "oracle"] as const;
export type DelegateRole = (typeof DELEGATE_ROLES)[number];

export interface DelegateRoleSpec {
	role: DelegateRole;
	/** One line shown in the delegate tool description so the model can pick a role (DG1). */
	summary: string;
	/** System-prompt instructions configured on the child conversation. */
	prompt: string;
	/** Tool-round budget for one child run (configure maxTurns). */
	maxTurns: number;
}

const SUBAGENT_RULE =
	"You are a subagent working in the same workspace as the parent chat, confined to the same folder. " +
	"You have the same tools and permissions as the parent chat, except you cannot create subagents of your own (there is no delegate tool for you). Do not try. " +
	"Answer with one self-contained report: lead with the conclusion, then the evidence (file paths and line numbers). " +
	"Your final message itself must contain the whole report — never reply with only a closing line or a bare DONE referring to text sent earlier, because the parent receives your final message, not the whole child transcript. " +
	"Your answer is returned to the parent agent, not shown to the user directly.";

export const DELEGATE_ROLE_SPECS: Record<DelegateRole, DelegateRoleSpec> = {
	reviewer: {
		role: "reviewer",
		summary: "reads named code and reports bugs, races and risks with file:line",
		maxTurns: 50,
		prompt:
			`${SUBAGENT_RULE}\nYour job is code review: read the code the parent names, look for bugs, races, and risks, ` +
			`and report findings ordered by severity with file:line references. Do not suggest fixes you have not verified in the code.`,
	},
	researcher: {
		role: "researcher",
		summary: "investigates a question across the codebase and docs and reports what it found and ruled out",
		maxTurns: 50,
		prompt:
			`${SUBAGENT_RULE}\nYour job is investigation: answer the parent's question from the codebase and docs, ` +
			`searching broadly before concluding. Report what you found, what you checked and ruled out, and anything you could not verify.`,
	},
	planner: {
		role: "planner",
		summary: "reads the code and returns a step-by-step plan with files, tests and risks; does not implement",
		maxTurns: 50,
		prompt:
			`${SUBAGENT_RULE}\nYour job is planning: read the relevant code and docs, then return a concrete step-by-step plan ` +
			`(steps, files touched, tests per step, risks). Do not implement the plan yourself; report it to the parent.`,
	},
	oracle: {
		role: "oracle",
		summary: "answers a focused question after checking the workspace for facts",
		maxTurns: 50,
		prompt:
			`${SUBAGENT_RULE}\nYour job is advice: answer the parent's question accurately and concisely, checking the workspace ` +
			`for facts before relying on memory. Say plainly when you do not know.`,
	},
};

export function delegateRoleSpec(role: string): DelegateRoleSpec | undefined {
	return (DELEGATE_ROLES as readonly string[]).includes(role) ? DELEGATE_ROLE_SPECS[role as DelegateRole] : undefined;
}
