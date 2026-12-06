// Per-chat confinement. A chat in folder F may only touch /workspace/F. A folder with the "orchestrator" switch
// on may touch the whole workspace (its parent and all subdirectories). Pure functions, no I/O except the
// symlink-aware check delegated to insideRoot.
import { insideRoot } from "./guard.js";

// `internet` (optional, absent = off) lets a sandboxed command reach the internet through the filtered proxy
// (runner/egress.ts). It has no effect on an orchestrator, which is not sandboxed.
export type Scope = { folder: string; orchestrator: boolean; internet?: boolean };

// The folder name is a plain single name (same rule as the app). Anything else is refused.
const FOLDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function validScope(scope: unknown): scope is Scope {
	if (!scope || typeof scope !== "object") return false;
	const s = scope as Record<string, unknown>;
	return typeof s.folder === "string" && FOLDER_RE.test(s.folder) && !s.folder.includes("..") && typeof s.orchestrator === "boolean" && (s.internet === undefined || typeof s.internet === "boolean");
}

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
