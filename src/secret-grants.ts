// Per-folder grants for secrets. The secret list is global; a folder (chat folder, "" = workspace root) starts with none.
// Only the person can change grants (re-auth + audit in server.ts). A missing or unreadable file means no grants (fail closed).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPrivateFolderName } from "./confine.js";

export type SecretGrants = Record<string, string[]>;

export function grantsFile(dataDir: string): string {
	return join(dataDir, "secret-grants.json");
}

export function loadGrants(dataDir: string): SecretGrants {
	const file = grantsFile(dataDir);
	if (!existsSync(file)) return {};
	try {
		const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
		const out: SecretGrants = {};
		for (const [folder, names] of Object.entries(raw)) {
			if (Array.isArray(names)) out[folder] = names.filter((n): n is string => typeof n === "string");
		}
		return out;
	} catch {
		return {};
	}
}

export function saveGrants(dataDir: string, grants: SecretGrants): void {
	mkdirSync(dataDir, { recursive: true });
	const file = grantsFile(dataDir);
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(grants, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, file);
}

export function hasGrant(grants: SecretGrants, folder: string, name: string): boolean {
	return grants[folder]?.includes(name) === true;
}

// Grant check for a chat's effective folder (BUG-05): a folderless chat's effective folder is its private
// folder (pdw-chat-<id>), which can never be granted by name (checkFolderName reserves it), so such a chat
// matches the workspace-root ("") grant instead. A real folder matches only its own grant.
export function hasGrantForFolder(grants: SecretGrants, effectiveFolder: string, name: string): boolean {
	return hasGrant(grants, effectiveFolder, name) || (isPrivateFolderName(effectiveFolder) && hasGrant(grants, "", name));
}

// Returns a new grants object with the grant added (on) or removed (off). Empty folders are dropped.
export function withGrant(grants: SecretGrants, folder: string, name: string, on: boolean): SecretGrants {
	const set = new Set(grants[folder] ?? []);
	if (on) set.add(name);
	else set.delete(name);
	const next: SecretGrants = { ...grants };
	if (set.size > 0) next[folder] = [...set].sort();
	else delete next[folder];
	return next;
}

// The message a tool returns when the folder has no grant. The model passes it on; it names no value.
export function noGrantMessage(name: string): string {
	return `This folder has no access to ${name}. Ask the user to grant it under Secrets.`;
}
