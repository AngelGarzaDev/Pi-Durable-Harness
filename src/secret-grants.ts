// Per-folder grants for secrets. The secret list is global; a folder starts with none.
// Only the person can change grants (re-auth + audit in server.ts). A missing or unreadable file means no grants (fail closed).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type SecretGrants = Record<string, string[]>;

export function grantsFile(dataDir: string): string {
	return join(dataDir, "secret-grants.json");
}

// Note: a legacy "" (workspace-root) entry in the file is kept here on purpose, so the start-up
// migration (src/folder-migration.ts migrateRootGrants) can copy it to the folders of chats that
// used to be folderless. hasGrantForFolder never matches "" (or falls back to it): every chat now
// has its own folder that can be granted directly.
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

// Grant check for a chat's effective folder: the folder's own entries only. The retired root-grant
// fallback (BUG-05, where a folderless chat's private folder matched the "" grant) is gone — every
// chat has a folder that can be granted by name, and "" never matches.
export function hasGrantForFolder(grants: SecretGrants, effectiveFolder: string, name: string): boolean {
	if (!effectiveFolder) return false;
	return hasGrant(grants, effectiveFolder, name);
}

// Returns a new grants object with the grant added (on) or removed (off). Empty folders are dropped.
// The "" folder is refused (a no-op returning an unchanged copy): folderless chats no longer exist,
// so there is no root folder to grant. A legacy "" entry already in the object is left untouched
// for the migration to copy and delete.
export function withGrant(grants: SecretGrants, folder: string, name: string, on: boolean): SecretGrants {
	if (folder === "") return { ...grants };
	const set = new Set(grants[folder] ?? []);
	if (on) set.add(name);
	else set.delete(name);
	const next: SecretGrants = { ...grants };
	if (set.size > 0) next[folder] = [...set].sort();
	else delete next[folder];
	return next;
}

// Pure start-up migration helper: copies any legacy "" (workspace-root) grant entries to each listed
// folder (merging with that folder's own entries, no duplicates) and deletes the "" entry. Callers
// pass the folders newly assigned by the migration, so only migrated chats inherit the root grant;
// real folders keep exactly their own grants. The input is not mutated.
export function migrateRootGrants(grants: SecretGrants, folders: string[]): SecretGrants {
	const root = grants[""] ?? [];
	const out: SecretGrants = {};
	for (const [folder, names] of Object.entries(grants)) {
		if (folder !== "") out[folder] = [...names];
	}
	for (const folder of folders) {
		if (folder === "") continue;
		if (root.length === 0 && !(folder in out)) continue;
		out[folder] = [...new Set([...(out[folder] ?? []), ...root])].sort();
	}
	return out;
}

// The message a tool returns when the folder has no grant. The model passes it on; it names no value.
export function noGrantMessage(name: string): string {
	return `This folder has no access to ${name}. Ask the user to grant it under Secrets.`;
}
