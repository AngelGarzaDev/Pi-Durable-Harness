import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ChatStateBackend } from "./chat-state-db.js";
import { sharedChatStateBackend } from "./chat-state-shared.js";

// Delegate children (subagent chats) and the parent chat + role they were spawned with, so the
// browser can banner a child chat and offer a way back to its parent (Card 4E). The role comes
// from the delegate spawn spec at creation time (src/delegate/tool.ts onChildCreated), never from
// the child's instructions. Pre-existing children have no entry and show no banner.

export interface SubagentParentInfo {
	role: string;
	parentId: string;
}

export type SubagentParents = Record<string, SubagentParentInfo>;

function cleanSubagentParents(raw: unknown): SubagentParents {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		return Object.fromEntries(
			Object.entries(raw).filter(
				(e): e is [string, SubagentParentInfo] =>
					/^\d+$/.test(e[0]) &&
					typeof e[1] === "object" &&
					e[1] !== null &&
					typeof (e[1] as SubagentParentInfo).role === "string" &&
					(e[1] as SubagentParentInfo).role !== "" &&
					typeof (e[1] as SubagentParentInfo).parentId === "string" &&
					/^\d+$/.test((e[1] as SubagentParentInfo).parentId),
			).map(([childId, info]) => [childId, { role: info.role, parentId: info.parentId }]),
		);
	}
	return {};
}

export function loadSubagentParentsLegacy(dataDir: string): SubagentParents {
	try {
		return cleanSubagentParents(JSON.parse(readFileSync(join(dataDir, "subagent-parents.json"), "utf8")) as unknown);
	} catch {
		// Nothing saved yet (or the file is damaged).
	}
	return {};
}

export function loadSubagentParents(dataDir: string, backend?: ChatStateBackend): SubagentParents {
	const b = backend ?? sharedChatStateBackend(dataDir);
	return cleanSubagentParents(Object.fromEntries(b.loadKind("subagentParents")));
}

export function saveSubagentParents(dataDir: string, parents: Readonly<SubagentParents>, backend?: ChatStateBackend): void {
	const b = backend ?? sharedChatStateBackend(dataDir);
	b.replaceKind("subagentParents", new Map<string, unknown>(Object.entries(parents)));
}

export function recordSubagentParent(parents: SubagentParents, childId: string, parentId: string, role: string): void {
	parents[childId] = { role, parentId };
}

// Bug H: drop the given chats' own entries, BY KEY ONLY. This deliberately never cascades to
// entries whose parentId is one of the removed ids: chat delete is a soft-hide, so a surviving
// child chat still exists (and stays openable by id) after its parent is hidden, and it keeps
// its banner/link back to that parent. Returns whether anything changed.
export function removeSubagentParents(parents: SubagentParents, ids: Iterable<string | number>): boolean {
	let changed = false;
	for (const id of ids) {
		const key = String(id);
		if (key in parents) {
			delete parents[key];
			changed = true;
		}
	}
	return changed;
}

// Bug H: startup-only prune. Drops entries whose child id is not known OR whose parentId is not
// known (both sets are every id in allConversations(), hidden and task-owned included): a
// hard-gone child needs no banner, and a hard-gone parent can no longer be opened from one.
// Unlike removeSubagentParents this is NOT the delete-time path — deleting a chat must not
// cascade (see above). Returns whether anything changed.
export function pruneSubagentParents(parents: SubagentParents, known: Iterable<string | number>): boolean {
	const keep = new Set([...known].map(String));
	let changed = false;
	for (const [childId, info] of Object.entries(parents)) {
		if (!keep.has(childId) || !keep.has(String(info.parentId))) {
			delete parents[childId];
			changed = true;
		}
	}
	return changed;
}
