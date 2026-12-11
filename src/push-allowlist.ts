// "Allow always" for git_push. The setting now lives at the folder level (WorkspaceConfig.pushWithoutAsking in
// workspace-config.json): every chat in a folder inherits it, and the harness/server read it per push. This file
// (DATA_DIR/push-allow.json, one flag per conversation) is the legacy per-chat store from before the folder level:
// at startup the server migrates each entry to its chat's effective folder and clears the file (see
// foldersToMigrate), and the effective check still ORs a legacy entry in so nothing slips during migration.
// Only the person can change either store (WS messages in server.ts, audited, app-token reauth). A missing or
// unreadable file means off (fail closed).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// conversation id -> true when pushes from that chat are allowed without a card (legacy per-chat entries).
export type PushAllowances = Record<string, boolean>;

export function allowancesFile(dataDir: string): string {
	return join(dataDir, "push-allow.json");
}

export function loadAllowances(dataDir: string): PushAllowances {
	const file = allowancesFile(dataDir);
	if (!existsSync(file)) return {};
	try {
		const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
		const out: PushAllowances = {};
		for (const [id, on] of Object.entries(raw)) if (on === true) out[id] = true;
		return out;
	} catch {
		return {};
	}
}

export function saveAllowances(dataDir: string, allowances: PushAllowances): void {
	mkdirSync(dataDir, { recursive: true });
	const file = allowancesFile(dataDir);
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(allowances, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, file);
}

export function isAllowed(allowances: PushAllowances, conversationId: string): boolean {
	return allowances[conversationId] === true;
}

// The folders a legacy per-chat allowance migration must switch on: the effective folder of every allowed chat,
// de-duplicated (folderOf maps a conversation id to its effective folder, private folder included). Pure, so the
// startup migration in server.ts and the tests share one rule.
export function foldersToMigrate(allowances: PushAllowances, folderOf: (conversationId: string) => string): string[] {
	const folders = new Set<string>();
	for (const id of Object.keys(allowances)) if (allowances[id] === true) folders.add(folderOf(id));
	return [...folders];
}

// A chat's effective allowance: its folder's setting (folderOn) or, during/after migration, a legacy per-chat
// entry. The folder setting is what every chat in the folder inherits.
export function effectivePushAllowed(folderOn: boolean, allowances: PushAllowances, conversationId: string): boolean {
	return folderOn === true || isAllowed(allowances, conversationId);
}

// Returns a new object with the chat's setting changed. Off removes the entry.
export function withAllowance(allowances: PushAllowances, conversationId: string, on: boolean): PushAllowances {
	const next: PushAllowances = { ...allowances };
	if (on) next[conversationId] = true;
	else delete next[conversationId];
	return next;
}

// Whether a push-decide turns the folder's Allow always setting on. Pure, so the server and the tests share one rule.
// requested: the card's checkbox was ticked. delivered: the decision reached the parked push (the grant is saved only then).
// main is never granted: pushes to main always get a card.
export function grantAfterDecision(push: { branch: string }, approve: boolean, requested: boolean, delivered: boolean): boolean {
	return approve && requested && push.branch !== "main" && delivered;
}
