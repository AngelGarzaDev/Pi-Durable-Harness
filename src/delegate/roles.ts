// Delegate roles for the billion-context delegates port (D2, docs/PLAN.md "delegates port").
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
	/** System-prompt instructions configured on the child conversation. */
	prompt: string;
	/** Tool-round budget for one child run (configure maxTurns). */
	maxTurns: number;
}

const SUBAGENT_RULE =
	"You are a subagent working in the same workspace as the parent chat, confined to the same folder. " +
	"You have the same tools and permissions as the parent chat, except you cannot create subagents of your own (there is no delegate tool for you). Do not try. " +
	"Answer with one self-contained report: lead with the conclusion, then the evidence (file paths and line numbers). " +
	"Your answer is returned to the parent agent, not shown to the user directly.";

export const DELEGATE_ROLE_SPECS: Record<DelegateRole, DelegateRoleSpec> = {
	reviewer: {
		role: "reviewer",
		maxTurns: 25,
		prompt:
			`${SUBAGENT_RULE}\nYour job is code review: read the code the parent names, look for bugs, races, and risks, ` +
			`and report findings ordered by severity with file:line references. Do not suggest fixes you have not verified in the code.`,
	},
	researcher: {
		role: "researcher",
		maxTurns: 25,
		prompt:
			`${SUBAGENT_RULE}\nYour job is investigation: answer the parent's question from the codebase and docs, ` +
			`searching broadly before concluding. Report what you found, what you checked and ruled out, and anything you could not verify.`,
	},
	planner: {
		role: "planner",
		maxTurns: 25,
		prompt:
			`${SUBAGENT_RULE}\nYour job is planning: read the relevant code and docs, then return a concrete step-by-step plan ` +
			`(steps, files touched, tests per step, risks). Do not implement the plan yourself; report it to the parent.`,
	},
	oracle: {
		role: "oracle",
		maxTurns: 25,
		prompt:
			`${SUBAGENT_RULE}\nYour job is advice: answer the parent's question accurately and concisely, checking the workspace ` +
			`for facts before relying on memory. Say plainly when you do not know.`,
	},
};

export function delegateRoleSpec(role: string): DelegateRoleSpec | undefined {
	return (DELEGATE_ROLES as readonly string[]).includes(role) ? DELEGATE_ROLE_SPECS[role as DelegateRole] : undefined;
}

// Unique job phrase per role prompt above. The server uses these to name the role of a child chat
// it opens (its configured instructions are the role prompt, possibly with rules around it), so the
// browser can label the chat as that subagent instead of a generic one. Keep in sync with the prompts.
const ROLE_JOB_PHRASES: [DelegateRole, string][] = [
	["reviewer", "Your job is code review"],
	["researcher", "Your job is investigation"],
	["planner", "Your job is planning"],
	["oracle", "Your job is advice"],
];

/** The delegate role whose prompt a child's instructions carry, or null when none matches. */
export function delegateRoleFromInstructions(instructions: string | null | undefined): DelegateRole | null {
	if (!instructions) return null;
	for (const [role, phrase] of ROLE_JOB_PHRASES) if (instructions.includes(phrase)) return role;
	return null;
}
