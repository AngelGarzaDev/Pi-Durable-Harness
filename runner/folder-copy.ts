// Copies one workspace folder (/workspace/<from>) to another (/workspace/<to>). Pure filesystem, kept free
// of server code so it can be unit tested. Used when a folderless chat is forked, so the fork starts from a
// copy of the parent's private folder (BUG-20). Only plain single folder names directly under the root are
// accepted. The source must be a real directory (a symlink source is refused, never followed); symlinks
// inside the tree are copied as links, so a later read through the runner guard still refuses any escape.
import { cpSync, existsSync, lstatSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { FOLDER_NAME_RE } from "./folder-delete.js";
import { hasSymlinkComponent, insideRoot } from "./guard.js";

export type FolderCopyResult = { ok: true } | { ok: false; status: number; error: string };

function plainChild(root: string, folder: unknown): string | undefined {
	if (typeof folder !== "string" || !FOLDER_NAME_RE.test(folder) || folder.includes("..")) return undefined;
	const target = join(root, folder);
	if (dirname(target) !== root || basename(target) !== folder) return undefined;
	return target;
}

export function copyWorkspaceFolder(root: string, from: unknown, to: unknown): FolderCopyResult {
	const src = plainChild(root, from);
	const dst = plainChild(root, to);
	if (src === undefined || dst === undefined) {
		return { ok: false, status: 400, error: "Folder must be a plain folder name under the workspace." };
	}
	let stat;
	try {
		stat = lstatSync(src);
	} catch {
		return { ok: false, status: 404, error: "Source folder not found." };
	}
	if (stat.isSymbolicLink() || !stat.isDirectory() || hasSymlinkComponent(root, src) || !insideRoot(root, src)) {
		return { ok: false, status: 400, error: "Source folder is not a real folder in the workspace." };
	}
	if (existsSync(dst)) return { ok: false, status: 409, error: "Destination folder already exists." };
	cpSync(src, dst, { recursive: true });
	return { ok: true };
}
