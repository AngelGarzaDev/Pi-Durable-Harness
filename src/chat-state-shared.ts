// Arch B3a (docs/agents/PLAN.md) — the shared per-dataDir ChatStateBackend used as the default
// backend by the wired settings classes. One backend per resolved absolute dataDir for the
// life of the process; it is opened and migrateChatState() runs on first use, BEFORE any
// caller can write through it (the load-bearing migrate-before-writes rule from the GATE
// review), and only a successfully migrated backend is cached.
import { resolve } from "node:path";
import { chatStateDbPath, openChatStateBackend, type ChatStateBackend } from "./chat-state-db.js";
import { migrateChatState } from "./chat-state-migration.js";

const sharedBackends = new Map<string, ChatStateBackend>();

export function sharedChatStateBackend(dataDir: string): ChatStateBackend {
	const key = resolve(dataDir);
	const cached = sharedBackends.get(key);
	if (cached) return cached;
	// An open failure propagates directly: openChatStateBackend already closes its own
	// handle on failure, and nothing is cached. A migrate failure closes best-effort,
	// caches nothing, and rethrows the original error.
	const backend = openChatStateBackend(chatStateDbPath(key));
	try {
		migrateChatState(key, backend);
	} catch (error) {
		try {
			backend.close();
		} catch {
			// Best-effort: closing after a failed migrate must not mask the migrate failure.
		}
		throw error;
	}
	sharedBackends.set(key, backend);
	return backend;
}

export function closeSharedChatStateBackend(dataDir: string): void {
	const key = resolve(dataDir);
	const backend = sharedBackends.get(key);
	if (!backend) return;
	sharedBackends.delete(key);
	backend.close();
}
