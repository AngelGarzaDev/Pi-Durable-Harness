// The github_push tool: the model asks to push main, or an agent/<name>-<task> branch, to origin. The app makes a proposal (commits and file names), parks the
// call on an approval signal, and pushes only when the person clicks Approve. Reject, expiry or a failed check push nothing.
import { defineExtension, defineSignal, defineTool } from "@earendil-works/pi-durable";
import { bool, obj, opt, str } from "@earendil-works/pi-schema";
import { ASK_TIMEOUT_MS } from "../agent/ask.js";
import type { CommitLine, NameStatus } from "./git-policy.js";
import { GITHUB_TOKEN_SECRET, GitPushService } from "./git-push.js";
import { noGrantMessage } from "../secrets/secret-grants.js";

export const GITHUB_PUSH_TOOL = "github_push";
export const MAX_LISTED_FILES = 300;

// The person's decision, delivered under the approval id.
export const PushDecisionSignal = defineSignal({
	name: "app.push-decision",
	version: 1,
	schema: obj({ approve: bool() }),
});

const PushParameters = obj({
	reason: opt(str({ minLength: 1, maxLength: 500 })),
	branch: opt(str({ minLength: 1, maxLength: 80 })),
	// Optional repo subfolder inside the chat folder (relative, e.g. "Pi-Durable-Harness"); omit for a repo at the folder root.
	directory: opt(str({ minLength: 1, maxLength: 500 })),
	// Optional paired repo to push to (owner/repo or https://github.com/owner/repo); omit for the Git remote setting's repo.
	repo: opt(str({ minLength: 1, maxLength: 300 })),
	// Remote SSH source: both or neither (the service refuses a half-given pair). See the tool description.
	host: opt(str({ minLength: 1, maxLength: 63 })),
	remotePath: opt(str({ minLength: 1, maxLength: 500 })),
});

type PushCheckpoint = { id: string };

// What the approval card shows.
export type PushDetails = {
	id: string;
	reason: string;
	folder: string;
	// Repo subfolder inside folder ("" = the folder root; also "" for a remote source). Absent only on legacy cards.
	directory: string;
	// "<host>:<path>" when the bundle came from a remote SSH checkout; absent for the local workspace.
	source?: string;
	// Paired repo this push targets ("owner/repo"); absent on legacy cards.
	repo?: string;
	branch: string;
	tip: string;
	remoteTip?: string;
	commitCount: number;
	commits: CommitLine[];
	files: NameStatus[];
	filesTotal: number;
};

// granted(conversationId, secretName) says whether the chat's folder may use that repo's key; without it nothing is proposed or pushed.
// folderOf maps the conversation to its chat folder, which is the repo the push is made from.
// remoteAllowed(conversationId, host) says whether the folder has that host's ssh-<host> server enabled; a remote
// push from a host the folder never enabled is refused (the same switch that gates the ssh-<host> remote_exec tools).
export function githubPushExtension(service: GitPushService, granted: (conversationId: string, secretName: string) => boolean, folderOf: (conversationId: string) => string, allowed: (conversationId: string) => boolean = () => false, remoteAllowed: (conversationId: string, host: string) => boolean = () => false) {
	const tool = defineTool<typeof PushParameters, PushDetails, PushCheckpoint>({
		name: GITHUB_PUSH_TOOL,
		description:
			"Push a branch of this chat's workspace repository to GitHub (origin). branch defaults to main; for review, use a branch named " +
			"agent/<name>-<task>, never main unless the person asks. Only main and agent/<name>-<task> branches (max 80 chars) can be pushed, and only as fast-forwards; rewritten or diverged history is refused. Use this tool, not bash, whenever the person asks to push, publish " +
			"or upload commits to GitHub. Bash cannot push: it has no GitHub token. Needs the folder's grant for that repo's key. The person must normally approve the exact commits and files " +
			"in the chat first; exception: if the folder's Allow always (documented in settings as Pushes without asking) is on, a push to a non-main branch is sent with no card (main always asks). The approval card shows the tip and counts, at most the first 200 commits and 300 files, and expires after 24 hours. Give a short reason the person can read. " +
			"repo (optional) names a paired repo to push to (owner/repo or its https://github.com address, paired with its own key under Settings > Git repos); omit it to push to the Git remote setting's repo. If the repository is in a subfolder of this chat's folder, pass directory (a relative path from the chat folder root, e.g. \"Pi-Durable-Harness\"); omit it for a repository at the folder root. directory cannot be combined with host/remotePath. " +
			"If the commits were made and tested in a checkout on a remote host reachable over SSH (the ssh-<host> remote_exec tools, which must be enabled for this folder), pass " +
			"host (the portal host name, without the ssh- prefix) and remotePath (that checkout's absolute path on the host, or ~/...): the app " +
			"bundles the branch there and the same approval applies (including the Allow always exception for non-main branches) — the token never leaves the app and the remote host needs no GitHub " +
			"credential. The commits must already be made in that checkout; uncommitted changes are not included.",
		parameters: PushParameters,
		// Phase 2 codemode: parked tools are model-only, so scripts cannot reach them (a nested parked
		// approval would be invisible to the top-level push cards).
		callers: ["model"],
		replay: "safe",
		async execute(args, api, context) {
			// Memoized, so a rerun after a crash uses the same approval id, signal key and proposal files.
			const id = await api.memo("push.id", crypto.randomUUID(), context);
			const text = (t: string, isError = false) => ({ output: [{ type: "text" as const, text: t }], isError });
			// The folder must be granted the resolved repo's key before anything is proposed or pushed (also on a
			// wake replay, where args return with the approval). An explicit repo needs a pairing; without one the
			// refusal is returned here. No repo + an unusable default remote falls through so the service keeps
			// naming that problem exactly as before.
			if (args.repo !== undefined && typeof args.repo !== "string") return text(`Repo "${String(args.repo)}" is not an owner/repo name or a https://github.com/owner/repo address.`, true);
			const target = service.targetFor(typeof args.repo === "string" ? args.repo : undefined);
			if (!target.ok) {
				if (args.repo !== undefined) return text(target.error, true);
				if (!granted(String(api.conversationId), GITHUB_TOKEN_SECRET)) return text(noGrantMessage(GITHUB_TOKEN_SECRET), true);
			} else if (!granted(String(api.conversationId), target.secretName)) {
				return text(noGrantMessage(target.secretName), true);
			}
			// A remote push runs a command on the named host through the app's portal exec, so it needs the same
			// folder enablement as that host's ssh-<host> tools. Checked before both the propose and the wake path
			// (args are replayed on wake), so Allow always cannot silently push from a host the folder switched off.
			if (args.host !== undefined && !remoteAllowed(String(api.conversationId), args.host)) {
				// On a wake replay a proposal from the earlier propose() call may exist; discard it so the
				// bundle is not orphaned. On a first call nothing was proposed yet, so this is a no-op.
				service.discard(id);
				return text(`SSH access to host '${args.host}' is not enabled for this folder: the ssh-${args.host} server is off in the folder settings. Enable it, or push from the local workspace. Nothing was proposed or pushed.`, true);
			}
			if (api.wake !== undefined) {
				const state = await api.readSignal(PushDecisionSignal, id, context);
				if (state !== undefined && state.kind === "value") {
					if (!state.value.approve) {
						service.discard(id);
						return text("The user rejected the push. Nothing was pushed.");
					}
					const pushed = await service.push(id);
					return pushed.ok ? text(pushed.message) : text(`The push failed: ${pushed.error}`, true);
				}
				service.discard(id);
				return text("The user did not answer the push in time. Nothing was pushed.", true);
			}
			const branch = args.branch ?? "main";
			// Both or neither: a half-given pair is passed through so the service can refuse it with the reason.
			const remote = args.host !== undefined || args.remotePath !== undefined ? { host: args.host ?? "", path: args.remotePath ?? "" } : undefined;
			const proposed = await service.propose(id, branch, folderOf(String(api.conversationId)), args.directory ?? "", remote, typeof args.repo === "string" ? args.repo : undefined);
			if (!proposed.ok) return text(proposed.error.startsWith("No GitHub token is set.") ? proposed.error : `Cannot propose a push: ${proposed.error}`, true);
			const p = proposed.proposal;
			// Allow always: the folder setting (every chat in the folder inherits it) approves a push to a non-main branch without a card. The same checks run
			// (fast-forward against origin) and the result still goes into the transcript. Main always asks.
			if (branch !== "main" && allowed(String(api.conversationId))) {
				const pushed = await service.push(id);
				return pushed.ok
					? text(`${pushed.message} (Sent without asking: Allow always is on for this folder, branch ${branch}.)`)
					: text(`The push failed: ${pushed.error}`, true);
			}
			const details: PushDetails = {
				id,
				reason: args.reason ?? "",
				folder: folderOf(String(api.conversationId)),
				directory: p.directory ?? "",
				...(p.source ? { source: p.source } : {}),
				...(p.repoKey ? { repo: p.repoKey } : {}),
				branch: p.branch,
				tip: p.tip,
				remoteTip: p.remoteTip,
				commitCount: p.commitCount,
				commits: p.commits,
				files: p.files.slice(0, MAX_LISTED_FILES),
				filesTotal: p.files.length,
			};
			await api.details(details, context);
			return {
				kind: "sleep",
				checkpoint: { id },
				signals: [PushDecisionSignal.key(id)],
				until: api.now() + ASK_TIMEOUT_MS,
			};
		},
	});
	return defineExtension({ name: "github-push", tools: [tool] });
}

// Approval cards for the browser: parked github_push calls with their details. Same rule as ask_user: only "sleeping" slots.
export type PendingPush = PushDetails & { taskId: number; key: string };
export function pendingPushes(docs: Record<string, unknown> | undefined): PendingPush[] {
	const slots = (docs?.["pi.live"] as { tools?: unknown[] } | undefined)?.tools;
	if (!Array.isArray(slots)) return [];
	const out: PendingPush[] = [];
	for (const slot of slots) {
		const s = slot as { name?: unknown; status?: unknown; taskId?: unknown; details?: unknown };
		if (s.name !== GITHUB_PUSH_TOOL || s.status !== "sleeping" || typeof s.taskId !== "number") continue;
		const d = s.details as Partial<PushDetails> | undefined;
		if (!d || typeof d.id !== "string" || typeof d.tip !== "string") continue;
		out.push({ ...(d as PushDetails), taskId: s.taskId, key: d.id });
	}
	return out;
}
