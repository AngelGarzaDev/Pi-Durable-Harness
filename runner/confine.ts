// Per-chat confinement enforcement on the runner. The folder-name pattern, the Scope shape and
// validScope live in shared/confine.ts (one definition for app + runner); the symlink-aware path
// checks below are runner-only because they delegate to insideRoot (runner/guard.ts).
import { insideRoot } from "./guard.js";
import { validScope, type Scope } from "../shared/confine.js";

export { validScope, type Scope };

// The host directory a scope may reach: the folder itself, or the workspace root for an orchestrator.
// `root` is the real (symlink-resolved) workspace directory. Returns undefined when the scope is invalid.
export function scopeRoot(root: string, scope: Scope): string | undefined {
	if (!validScope(scope)) return undefined;
	return scope.orchestrator ? root : `${root}/${scope.folder}`;
}

// True when `path` (host path, absolute or relative to `base`) may be used under this scope.
// The scope root must itself exist as a real directory inside `root`; otherwise nothing is allowed.
export function allowedUnderScope(root: string, scope: Scope | undefined, base: string, path: string): boolean {
	if (!scope) return false;
	const top = scopeRoot(root, scope);
	if (!top) return false;
	// The folder boundary is checked against the real folder, following symlinks, so a symlinked folder cannot escape.
	if (!insideRoot(root, top.slice(root.length + 1) || ".")) return false;
	return insideRoot(top, path.startsWith("/") ? path : `${base}/${path}`);
}

// Reads the scope from the x-confine request header (a JSON object). An absent header means no scope (the workspace
// boundary applies, as before). A present but malformed header is refused by the caller, never widened.
export function scopeFromHeader(value: string | string[] | undefined): { ok: true; scope?: Scope } | { ok: false } {
	if (value === undefined) return { ok: true };
	if (typeof value !== "string") return { ok: false };
	try {
		const parsed = JSON.parse(value) as unknown;
		return validScope(parsed) ? { ok: true, scope: parsed } : { ok: false };
	} catch {
		return { ok: false };
	}
}
