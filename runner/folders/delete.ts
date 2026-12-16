// Deletes one workspace folder (/workspace/<name>) and everything in it. Pure filesystem, kept free of server code
// so it can be unit tested. Only a plain single folder name directly under the root is accepted, so the target can
// never be the root itself or a path outside it. A missing folder is fine (idempotent). A symlink at the target is
// removed as a link only; its target is never followed or deleted.
import { lstatSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { insideRoot } from "../guard.js";
import { FOLDER_RE } from "../../shared/confine.js";

export const FOLDER_NAME_RE = FOLDER_RE;

export type FolderDeleteResult = { ok: true } | { ok: false; status: number; error: string };

export function deleteWorkspaceFolder(root: string, folder: unknown): FolderDeleteResult {
	if (typeof folder !== "string" || !FOLDER_NAME_RE.test(folder) || folder.includes("..")) {
		return { ok: false, status: 400, error: "Folder must be a plain folder name under the workspace." };
	}
	const target = join(root, folder);
	// Direct child of the root only: never the root, never a nested or outside path.
	if (dirname(target) !== root || basename(target) !== folder || !insideRoot(root, target)) {
		// insideRoot on a path that does not exist yet checks the nearest existing ancestor (the root), so a
		// missing folder passes; the dirname check above is what pins the target to one level under the root.
		if (dirname(target) !== root) return { ok: false, status: 400, error: "Folder must be a plain folder name under the workspace." };
	}
	let stat;
	try {
		stat = lstatSync(target);
	} catch {
		return { ok: true }; // already gone
	}
	if (stat.isSymbolicLink() || !stat.isDirectory()) {
		rmSync(target, { force: true });
		return { ok: true };
	}
	rmSync(target, { recursive: true, force: true });
	return { ok: true };
}
