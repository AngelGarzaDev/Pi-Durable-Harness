// Staged folder uploads: files land in <workspace>/.staging/<id>/ and only move into place when the whole folder
// has arrived (commitStaged). Pure filesystem checks, kept free of server code so they can be unit tested.
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, rmdirSync, statSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { insideRoot, hasSymlinkComponent } from "./guard.js";

export const STAGING_DIR = ".staging";
export const STAGE_ID_RE = /^[a-f0-9]{32}$/;
export const STAGE_TRIES = 50;
export const STAGE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// Orphan single-file upload temps (.upload-* in the destination dir, runner/file-worker.ts) are swept
// after a day (the staging horizon): an active upload refreshes its temp's mtime on every chunk, and a
// worker that idles out is stopped within minutes, so a day-old temp has no live writer. The long horizon
// keeps a paused>1h upload on a still-busy worker bind from losing its temp mid-stream (reviewer L2).
// The sole creator (runner/file-worker.ts) names temps `.upload-${randomBytes(8).toString("hex")}`, i.e.
// exactly 16 lowercase hex chars, so the sweep matches that exact shape only — never a user file that
// merely starts with `.upload-` (bug D). It is also capped at depth 8 below the root: UPLOAD_MAX_DEPTH=8
// in src/uploads.ts bounds an upload's relative path (including the file name) to 8 parts, so a legit
// non-staged temp's parent is at most 8 levels below the root (the folder plus up to 7 subdirs inside it).
export const UPLOAD_TMP_RE = /^\.upload-[0-9a-f]{16}$/;
export const UPLOAD_TMP_MAX_DEPTH = 8;
export const UPLOAD_TMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// Dirs the upload sweep never descends into: .staging is owned by sweepStaging above, and .git /
// node_modules are large trees that can never hold a legit upload temp (bug D).
const UPLOAD_TMP_SKIP_DIRS = new Set([STAGING_DIR, ".git", "node_modules"]);

export type StageResult = { ok: true; name: string; path: string } | { ok: false; status: number; error: string };

function singleName(name: string): boolean {
	return name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\") && !name.includes("\0");
}

// Staging lives beside the destination: <folder>/.staging/<id>/<top>. Returns <id> when idHost is such a folder.
function stageIdOf(idHost: string): string | undefined {
	const id = basename(idHost);
	return basename(dirname(idHost)) === STAGING_DIR && STAGE_ID_RE.test(id) ? id : undefined;
}

// Moves the staged folder <folder>/.staging/<id>/<name> to <dirHost>/<name>. A taken name gets -2, -3, ... (never a merge).
// Reserving the name with mkdir (fails when taken) and then renaming over the empty reservation avoids a race.
export function commitStaged(root: string, stagedHost: string, dirHost: string, name: string): StageResult {
	if (!singleName(name)) return { ok: false, status: 400, error: "Unknown folder name." };
	const idHost = dirname(stagedHost);
	const id = stageIdOf(idHost);
	if (id === undefined || basename(stagedHost) !== name) return { ok: false, status: 400, error: "Not a staged folder." };
	if (!insideRoot(root, dirHost) || !insideRoot(root, stagedHost) || dirHost.split(sep).includes(STAGING_DIR)) {
		return { ok: false, status: 400, error: "Destination is outside the workspace." };
	}
	// BUG-09: a symlinked component in the destination (planted by the chat's shell) must not redirect the commit.
	if (hasSymlinkComponent(root, dirHost) || hasSymlinkComponent(root, stagedHost)) {
		return { ok: false, status: 400, error: "Destination is outside the workspace." };
	}
	try {
		if (!statSync(stagedHost).isDirectory()) return { ok: false, status: 400, error: "Not a staged folder." };
	} catch {
		return { ok: false, status: 404, error: "The staged folder is missing." };
	}
	mkdirSync(dirHost, { recursive: true });
	// Re-check right before moving files: mkdir above must not have followed a symlink out of the workspace.
	if (!insideRoot(root, dirHost)) return { ok: false, status: 400, error: "Destination is outside the workspace." };
	for (let n = 1; n <= STAGE_TRIES; n++) {
		const finalName = n === 1 ? name : `${name}-${n}`;
		const target = join(dirHost, finalName);
		try {
			mkdirSync(target);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
			throw error;
		}
		try {
			renameSync(stagedHost, target);
		} catch (error) {
			rmSync(target, { recursive: true, force: true });
			throw error;
		}
		// The id folder is empty now; remove it. Ignore failure: the sweep will catch leftovers.
		try {
			rmdirSync(idHost);
			rmdirSync(dirname(idHost));
		} catch {
			// not empty or already gone: left for the sweep
		}
		return { ok: true, name: finalName, path: target };
	}
	return { ok: false, status: 409, error: "Too many folders with that name." };
}

// Removes a whole staging folder <folder>/.staging/<id>. Idempotent: a missing folder is fine.
export function discardStaged(root: string, idHost: string): StageResult {
	if (stageIdOf(idHost) === undefined) return { ok: false, status: 400, error: "Not a staging folder." };
	rmSync(idHost, { recursive: true, force: true });
	return { ok: true, name: "", path: idHost };
}

// Removes staging folders whose modification time is older than maxAge. Returns how many were removed.
export function sweepStaging(root: string, now: number = Date.now(), maxAge: number = STAGE_MAX_AGE_MS): number {
	let removed = 0;
	let folders: string[];
	try {
		folders = readdirSync(root);
	} catch {
		return 0;
	}
	for (const folder of folders) {
		const dir = join(root, folder, STAGING_DIR);
		let entries: string[];
		try {
			entries = readdirSync(dir);
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (!STAGE_ID_RE.test(entry)) continue;
			const full = join(dir, entry);
			try {
				if (now - statSync(full).mtimeMs > maxAge) {
					rmSync(full, { recursive: true, force: true });
					removed++;
				}
			} catch {
				// vanished meanwhile
			}
		}
	}
	return removed;
}

// Removes orphan .upload-<16 hex> temps (see UPLOAD_TMP_MAX_AGE_MS) under root, down to
// UPLOAD_TMP_MAX_DEPTH: a single-file upload's temp sits in its destination dir, which may be nested
// below a chat folder. Symlinked dirs are never followed, .staging/.git/node_modules are skipped, and
// only regular files matching UPLOAD_TMP_RE exactly are removed (symlinks are left alone). Returns how
// many were removed.
export function sweepUploadTemps(root: string, now: number = Date.now(), maxAge: number = UPLOAD_TMP_MAX_AGE_MS): number {
	let removed = 0;
	const walk = (dir: string, depth: number): void => {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				// depth is this dir's depth below the root (root itself is 0), so recursing while
				// depth < UPLOAD_TMP_MAX_DEPTH still checks files inside a depth-8 directory and
				// never visits anything at depth 9.
				if (!UPLOAD_TMP_SKIP_DIRS.has(entry.name) && depth < UPLOAD_TMP_MAX_DEPTH) walk(full, depth + 1);
			} else if (UPLOAD_TMP_RE.test(entry.name) && entry.isFile()) {
				try {
					if (now - lstatSync(full).mtimeMs > maxAge) {
						rmSync(full, { force: true });
						removed++;
					}
				} catch {
					// vanished meanwhile
				}
			}
		}
	};
	walk(root, 0);
	return removed;
}
