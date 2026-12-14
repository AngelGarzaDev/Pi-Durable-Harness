import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Delegate children (subagent chats) and the parent chat + role they were spawned with, so the
// browser can banner a child chat and offer a way back to its parent (Card 4E). The role comes
// from the delegate spawn spec at creation time (src/delegate/tool.ts onChildCreated), never from
// the child's instructions. Pre-existing children have no entry and show no banner.

export interface SubagentParentInfo {
	role: string;
	parentId: string;
}

export type SubagentParents = Record<string, SubagentParentInfo>;

export function loadSubagentParents(dataDir: string): SubagentParents {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir, "subagent-parents.json"), "utf8")) as unknown;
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
	} catch {
		// Nothing saved yet (or the file is damaged).
	}
	return {};
}

export function saveSubagentParents(dataDir: string, parents: Readonly<SubagentParents>): void {
	mkdirSync(dataDir, { recursive: true });
	const path = join(dataDir, "subagent-parents.json");
	writeFileSync(`${path}.tmp`, JSON.stringify(parents, null, 2));
	renameSync(`${path}.tmp`, path);
}

export function recordSubagentParent(parents: SubagentParents, childId: string, parentId: string, role: string): void {
	parents[childId] = { role, parentId };
}
