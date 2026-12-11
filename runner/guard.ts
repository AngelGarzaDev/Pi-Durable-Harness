// Pure checks used by the runner. Kept free of server code so they can be unit tested.
import { timingSafeEqual, createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

// True when `path` (absolute, or relative to root) resolves inside `root`, following symlinks.
// A dangling symlink is refused: its target cannot be checked, so it is not trusted.
export function insideRoot(root: string, path: string): boolean {
	let probe = resolve(root, path);
	for (;;) {
		try {
			lstatSync(probe);
		} catch {
			// Nothing at this path yet (for example a file about to be created): check the nearest existing ancestor.
			const parent = dirname(probe);
			if (parent === probe) return false;
			probe = parent;
			continue;
		}
		try {
			const real = realpathSync(probe);
			return real === root || real.startsWith(root + sep);
		} catch {
			return false;
		}
	}
}


// True when any existing component of `path` below `root` is a symlink (BUG-09). insideRoot resolves the
// nearest existing ancestor, but a write that follows a symlinked parent can still land outside the intended
// folder if the link was planted between check and use; callers creating/writing through a path re-check with
// this immediately before the write (and realpath-check the created parent afterwards).
export function hasSymlinkComponent(root: string, path: string): boolean {
	const absRoot = resolve(root);
	const abs = resolve(absRoot, path);
	if (abs !== absRoot && !abs.startsWith(absRoot + sep)) return true;
	const rel = abs.slice(absRoot.length).split(sep).filter(Boolean);
	let cur = absRoot;
	for (const part of rel) {
		cur = join(cur, part);
		try {
			if (lstatSync(cur).isSymbolicLink()) return true;
		} catch {
			return false; // first missing component: everything below is created by us under a checked parent
		}
	}
	return false;
}
export function bearerMatches(header: string | undefined, token: string): boolean {
	if (!header?.startsWith("Bearer ")) return false;
	const digest = (s: string) => createHash("sha256").update(s).digest();
	return timingSafeEqual(digest(header.slice(7)), digest(token));
}
