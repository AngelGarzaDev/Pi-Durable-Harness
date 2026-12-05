import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Chats the person deleted from the sidebar. Pi Durable 1.6.0 has no delete API, so a deleted chat is only hidden:
// its stored history stays in session.sqlite. A hard delete is a separate, later decision (see docs/NOTES.md).

export function loadHiddenChats(dataDir: string): Set<string> {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir, "hidden-chats.json"), "utf8")) as unknown;
		if (Array.isArray(raw)) return new Set(raw.filter((id): id is string => typeof id === "string" && /^\d+$/.test(id)));
	} catch {
		// Nothing hidden yet.
	}
	return new Set();
}

export function saveHiddenChats(dataDir: string, hidden: ReadonlySet<string>): void {
	mkdirSync(dataDir, { recursive: true });
	const path = join(dataDir, "hidden-chats.json");
	writeFileSync(`${path}.tmp`, JSON.stringify([...hidden].sort(), null, 2));
	renameSync(`${path}.tmp`, path);
}

// Picks the chat to show after one is deleted: the first visible chat other than the deleted one, or undefined.
// Visible chats are in the order the sidebar shows them.
export function nextVisibleChat(visibleIds: readonly string[], deletedId: string): string | undefined {
	return visibleIds.find((id) => id !== deletedId);
}
