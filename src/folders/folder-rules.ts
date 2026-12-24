import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "../lib/json-file.js";
import type { AgentsRead } from "./agents-md.js";

// The rules for a workspace folder are its AGENTS.md file: the one place they live, editable by the person and by the
// model. This keeps the last text read per folder, so configuring a chat does not need a runner call. Before each
// request in a folder the file is read again (refresh), so an edit reaches the next answer.

export type FolderRulesDeps = {
	// Reads AGENTS.md in the folder through the runner.
	read(folder: string): Promise<AgentsRead>;
	// Writes AGENTS.md in the folder through the runner. False when the runner refused.
	write(folder: string, text: string): Promise<boolean>;
};

// Old workspace text (before single source), keyed by folder. Kept only until it moves into AGENTS.md.
export type LegacyRules = Record<string, string>;

export function loadLegacyRules(dataDir: string): LegacyRules {
	try {
		const raw = JSON.parse(readFileSync(join(dataDir, "workspace-instructions.json"), "utf8")) as unknown;
		if (raw && typeof raw === "object" && !Array.isArray(raw)) {
			return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].trim() !== ""));
		}
	} catch {
		// Nothing saved.
	}
	return {};
}

export function saveLegacyRules(dataDir: string, map: LegacyRules): void {
	const path = join(dataDir, "workspace-instructions.json");
	writeJsonAtomic(path, map, { mkdir: true });
}

export class FolderRules {
	private readonly rules = new Map<string, string>();
	// Folders read or set since start (RULES-RESTART): ensure() reads each folder at most once
	// per start. A folder whose read failed is not marked, so the next ensure retries.
	private readonly known = new Set<string>();
	private readonly ensuring = new Map<string, Promise<boolean>>();

	constructor(
		private readonly deps: FolderRulesDeps,
		private readonly legacy: LegacyRules,
		private readonly saveLegacy: (map: LegacyRules) => void,
	) {}

	// The last text read for a folder, or undefined when it has no rules.
	get(folder: string): string | undefined {
		return this.rules.get(folder);
	}

	// Sets the text the folder's rules are taken from (after the person saved AGENTS.md). Empty clears them.
	set(folder: string, text: string): void {
		this.known.add(folder);
		if (text.trim() !== "") this.rules.set(folder, text);
		else this.rules.delete(folder);
	}

	// Legacy text still waiting to move into AGENTS.md, if any.
	legacyText(folder: string): string | undefined {
		return this.legacy[folder];
	}

	// Drops the legacy text of a folder once AGENTS.md holds the rules.
	forgetLegacy(folder: string): void {
		if (this.legacy[folder] === undefined) return;
		delete this.legacy[folder];
		this.saveLegacy(this.legacy);
	}

	// Moves the cached rules and any legacy text to a folder's new name (folder rename). The text itself
	// travels with the folder's files on the runner; this only re-keys the in-memory copies.
	renameFolder(folder: string, newFolder: string): void {
		const wasKnown = this.known.delete(folder);
		const cached = this.rules.get(folder);
		if (cached !== undefined) {
			this.rules.delete(folder);
			this.rules.set(newFolder, cached);
			this.known.add(newFolder);
		} else if (wasKnown) {
			// Known-empty source: the target name must not keep its previous folder rules.
			this.rules.delete(newFolder);
			this.known.add(newFolder);
		} else {
			// Unknown source: clear any stale target entry so ensure re-reads the moved file.
			this.rules.delete(newFolder);
			this.known.delete(newFolder);
		}
		if (this.legacy[folder] !== undefined) {
			this.legacy[newFolder] = this.legacy[folder];
			delete this.legacy[folder];
			this.saveLegacy(this.legacy);
		}
	}

	// Reads AGENTS.md once per start when the folder is not yet known (neither read nor set).
	// True when the folder's rules are known afterwards (including a missing file); false when
	// the read failed, in which case the folder stays unknown and a later ensure retries. A
	// failed read keeps any previously cached rules (refresh semantics).
	async ensure(folder: string): Promise<boolean> {
		if (this.known.has(folder)) return true;
		const pending = this.ensuring.get(folder);
		if (pending) return pending;
		const promise = (async () => {
			const result = await this.refresh(folder);
			return result.error === undefined;
		})();
		this.ensuring.set(folder, promise);
		try {
			return await promise;
		} finally {
			if (this.ensuring.get(folder) === promise) this.ensuring.delete(folder);
		}
	}

	// Reads AGENTS.md again. A missing file with legacy text moves that text into AGENTS.md (one time). A runner
	// failure keeps the last rules and reports the error. `changed` tells the caller to re-apply the chats' instructions.
	async refresh(folder: string): Promise<{ changed: boolean; error?: string }> {
		const before = this.rules.get(folder);
		const read = await this.deps.read(folder);
		if ("error" in read) return { changed: false, error: read.error };
		let text = read.found ? read.text : undefined;
		if (!read.found && this.legacy[folder] !== undefined) {
			const moved = this.legacy[folder];
			if (await this.deps.write(folder, moved)) this.forgetLegacy(folder);
			text = moved;
		}
		this.set(folder, text ?? "");
		return { changed: this.rules.get(folder) !== before };
	}
}
