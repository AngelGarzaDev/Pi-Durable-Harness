// Shared confinement rules: the one folder-name pattern and scope shape used by BOTH the app (src/) and
// the runner (runner/). Pure, no I/O. The runner-only enforcement (scopeRoot/allowedUnderScope, which
// need the symlink-aware insideRoot in runner/guard.ts) stays in runner/confine.ts; the app-only
// folder-name policy (reserved chat-<id> names, load/save) stays in src/chat-folder.ts.

// The folder name is a plain single name: 1-64 letters/digits/dots/dashes/underscores, starting with a
// letter or digit. This is the ONLY definition; src/ and runner/ import it (guarded by
// tests/shared-dedupe.test.ts).
export const FOLDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// Per-chat confinement, as the app sends it to the runner in the x-confine header and as the runner
// enforces it. A chat in folder F may only touch /workspace/F; an orchestrator may touch the whole
// workspace. `internet` (absent = off) lets a sandboxed command reach the internet through the filtered
// proxy; it has no effect on an orchestrator, which is not sandboxed.
export type Scope = { folder: string; orchestrator: boolean; internet?: boolean };
// The app-side name for the same shape (app code imports it as ConfineScope from this file).
export type ConfineScope = Scope;

// The scope for one chat, as the app builds it: its folder and the folder's switches. Folderless chats
// no longer exist: every chat has an effective folder (its chosen folder, or the deterministic
// chat-<id> unfiled folder), so "" — and anything that is not a valid folder name — gets no scope.
// NOTE (divergence preserved on purpose): this builder checks FOLDER_RE only and coerces the switches
// (orchestrator/internet are on only when === true; the internet key is sent only when on, so the scope
// of a chat without internet keeps its previous shape). The runner's validScope below is stricter (it
// also refuses ".." and non-boolean switches) because it validates untrusted header input. Do not
// "unify" these two without changing one side's behaviour deliberately.
export function scopeFor(folder: string, orchestrator: boolean | undefined, internet?: boolean): ConfineScope | undefined {
	if (typeof folder !== "string" || !FOLDER_RE.test(folder)) return undefined;
	return internet === true ? { folder, orchestrator: orchestrator === true, internet: true } : { folder, orchestrator: orchestrator === true };
}

// True when an untrusted scope value (parsed from the x-confine header) is a valid Scope.
export function validScope(scope: unknown): scope is Scope {
	if (!scope || typeof scope !== "object") return false;
	const s = scope as Record<string, unknown>;
	return typeof s.folder === "string" && FOLDER_RE.test(s.folder) && !s.folder.includes("..") && typeof s.orchestrator === "boolean" && (s.internet === undefined || typeof s.internet === "boolean");
}

// The push directory (GP-2): the repository's subfolder inside a chat folder, as a relative POSIX
// path from the chat folder root. This is the ONE definition shared by the app (src/) and the runner
// (runner/): structural validation only (not FOLDER_RE per segment — spaces and leading-dot names
// are legal); confinement comes from the folder bind plus the runner's realpath check. Returns ""
// for the folder root (omitted, "", ".", "./"), the normalized path otherwise, or undefined when
// invalid: not a string, over 500 chars, control chars, a backslash, an absolute/`~`/drive-letter
// path, or any ""/"."/".." segment after stripping a leading "./" and trailing "/" (`a..b` is legal).
export function normalizeRepoDirectory(input: unknown): string | undefined {
	if (input === undefined || input === null) return "";
	if (typeof input !== "string") return undefined;
	if (input.length > 500) return undefined;
	if (/[\u0000-\u001f\u007f]/.test(input)) return undefined;
	if (input.includes("\\")) return undefined;
	if (input === "" || input === ".") return "";
	if (input.startsWith("/") || input.startsWith("~") || /^[A-Za-z]:/.test(input)) return undefined;
	let s = input;
	while (s.startsWith("./")) s = s.slice(2);
	while (s.endsWith("/")) s = s.slice(0, -1);
	if (s === "" || s === ".") return "";
	if (s.split("/").some((seg) => seg === "" || seg === "." || seg === "..")) return undefined;
	return s;
}
