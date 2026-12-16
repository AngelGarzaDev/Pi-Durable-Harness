// Renames one workspace folder (/workspace/<name> -> /workspace/<newName>) on the runner. Pure filesystem, kept
// free of server code so it can be unit tested. Only plain single folder names directly under the root are
// accepted, so neither path can be the root itself or outside it. A symlink at either name is refused (never
// followed). An existing destination — directory, file or link — is refused, so a rename never merges or
// overwrites. The move is a single renameSync, so a failure leaves the source where it was.
import { lstatSync, renameSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { insideRoot } from "../guard.js";
import { FOLDER_RE } from "../../shared/confine.js";

export const FOLDER_NAME_RE = FOLDER_RE;

export type FolderRenameFsResult = { ok: true } | { ok: false; status: number; error: string };

function plainChild(root: string, name: unknown): string | undefined {
	if (typeof name !== "string" || !FOLDER_NAME_RE.test(name) || name.includes("..")) return undefined;
	const target = join(root, name);
	if (dirname(target) !== root || basename(target) !== name || !insideRoot(root, target)) return undefined;
	return target;
}

export function renameWorkspaceFolder(root: string, folder: unknown, newFolder: unknown): FolderRenameFsResult {
	const src = plainChild(root, folder);
	const dst = plainChild(root, newFolder);
	if (src === undefined || dst === undefined) {
		return { ok: false, status: 400, error: "Both folder names must be plain folder names under the workspace." };
	}
	if (src === dst) return { ok: false, status: 400, error: "The new name is the same as the current name." };
	let stat;
	try {
		stat = lstatSync(src);
	} catch {
		return { ok: false, status: 404, error: "That folder does not exist on the runner." };
	}
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		return { ok: false, status: 400, error: "Only a real folder can be renamed." };
	}
	try {
		lstatSync(dst);
		return { ok: false, status: 409, error: "A folder or file with the new name already exists on the runner." };
	} catch {
		// Destination is free — the normal case.
	}
	try {
		renameSync(src, dst);
	} catch {
		return { ok: false, status: 500, error: "Could not rename that folder on the runner." };
	}
	return { ok: true };
}
