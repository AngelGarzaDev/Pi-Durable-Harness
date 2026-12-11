// Adopts a retired private folder into its Phase-3 unfiled folder (/workspace/pdw-chat-<id> ->
// /workspace/chat-<id>) on the runner. The app container has no workspace mount, so the start-up
// migration in src/folder-migration.ts cannot move directories itself in deployment; the server
// calls this endpoint for each numeric chat id whose folder is its chat-<id> folder. Idempotent:
// a missing source is a no-op (already adopted, or the fs-side migration already moved it), which
// also makes a failed first attempt retriable on the next start. Merge semantics mirror the
// app-side migration: a missing destination is a rename; an existing plain directory destination
// keeps its entries and colliding source entries are preserved as <name>.migrated-<id> (-2, ...).
// A symlinked source or destination is refused, never followed.
import { lstatSync, readdirSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { insideRoot } from "./guard.js";

export type FolderAdoptResult = { ok: true; moved: boolean } | { ok: false; status: number; error: string };

function plainDirChild(root: string, name: string): string | undefined {
	// name is built by us from a digits-only id, but check containment anyway (defence in depth).
	const target = join(root, name);
	return insideRoot(root, target) ? target : undefined;
}

function isPlainDir(path: string): boolean {
	try {
		const stat = lstatSync(path);
		return stat.isDirectory() && !stat.isSymbolicLink();
	} catch {
		return false;
	}
}

export function adoptPrivateFolder(root: string, id: unknown): FolderAdoptResult {
	if (typeof id !== "string" && typeof id !== "number") return { ok: false, status: 400, error: "A numeric chat id is required." };
	const idStr = String(id);
	if (!/^\d+$/.test(idStr)) return { ok: false, status: 400, error: "A numeric chat id is required." };
	const src = plainDirChild(root, `pdw-chat-${idStr}`);
	const dst = plainDirChild(root, `chat-${idStr}`);
	if (!src || !dst) return { ok: false, status: 400, error: "Folder names are outside the workspace." };
	let srcStat;
	try {
		srcStat = lstatSync(src);
	} catch {
		return { ok: true, moved: false }; // already adopted (or never existed): idempotent no-op
	}
	if (srcStat.isSymbolicLink() || !srcStat.isDirectory()) return { ok: false, status: 400, error: "Only a real folder can be adopted." };
	let dstExists = true;
	try {
		lstatSync(dst);
	} catch {
		dstExists = false;
	}
	if (!dstExists) {
		try {
			renameSync(src, dst);
		} catch {
			return { ok: false, status: 500, error: "Could not move the private folder on the runner." };
		}
		return { ok: true, moved: true };
	}
	if (!isPlainDir(dst)) return { ok: false, status: 400, error: "The destination folder is not a real folder." };
	let children: string[];
	try {
		children = readdirSync(src);
	} catch {
		return { ok: false, status: 500, error: "Could not list the private folder on the runner." };
	}
	let mergedAny = false;
	for (const child of children) {
		if (child === "" || child === "." || child === ".." || child.includes("/") || child.includes("\\")) continue;
		let to = join(dst, child);
		if (insideRoot(dst, to) === false) continue;
		try {
			lstatSync(to);
			to = join(dst, `${child}.migrated-${idStr}`);
			let n = 2;
			for (;;) {
				try {
					lstatSync(to);
					to = join(dst, `${child}.migrated-${idStr}-${n++}`);
				} catch {
					break;
				}
			}
		} catch {
			// Destination name is free — the normal case.
		}
		try {
			renameSync(join(src, child), to);
			mergedAny = true;
		} catch {
			return { ok: false, status: 500, error: "Could not move a file from the private folder on the runner." };
		}
	}
	try {
		if (readdirSync(src).length === 0) rmdirSync(src);
	} catch {
		// Source left in place (not empty): a later start retries the adopt.
	}
	return { ok: true, moved: mergedAny };
}
