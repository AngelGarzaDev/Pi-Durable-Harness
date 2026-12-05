// "Allow always" for git_push, per chat. A chat with the setting on sends its pushes without an approval card.
// The setting is one flag per conversation, stored in DATA_DIR/push-allow.json. Only the person can change it
// (WS messages in server.ts, audited). A missing or unreadable file means off (fail closed).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// conversation id -> true when pushes from that chat are allowed without a card.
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

// Returns a new object with the chat's setting changed. Off removes the entry.
export function withAllowance(allowances: PushAllowances, conversationId: string, on: boolean): PushAllowances {
	const next: PushAllowances = { ...allowances };
	if (on) next[conversationId] = true;
	else delete next[conversationId];
	return next;
}

// Whether a push-decide turns the chat's Allow always setting on. Pure, so the server and the tests share one rule.
// requested: the card's checkbox was ticked. delivered: the decision reached the parked push (the grant is saved only then).
// main is never granted: pushes to main always get a card.
export function grantAfterDecision(push: { branch: string }, approve: boolean, requested: boolean, delivered: boolean): boolean {
	return approve && requested && push.branch !== "main" && delivered;
}
