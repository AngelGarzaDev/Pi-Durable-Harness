// Path validation for the folder file browser (FOLDER-FILES). Pure, no I/O: the runner re-checks every
// path against the real filesystem (insideWorkspace + symlink-component refusal in the file worker), so
// this validator only shapes what the browser may ask for: a relative POSIX path with no dot-segments.
// Dot-segments are refused outright, which keeps dotfiles, .staging/ and .upload-* temps hidden and
// undownloadable through the browser endpoints.
export const BROWSE_MAX_DEPTH = 32;
export const BROWSE_MAX_PATH = 1000;
export const BROWSE_MAX_SEGMENT = 255;

// "" (the folder root) or a normalized relative path like "docs/a b.txt"; undefined when invalid:
// overlong, control chars or a backslash, absolute / ~ / drive-letter, or any segment that is empty,
// ".", "..", starts with "." (dotfiles), or overlong; deeper than BROWSE_MAX_DEPTH.
export function validateBrowsePath(raw: string | null | undefined): string | undefined {
	if (raw === null || raw === undefined || raw === "") return "";
	const s = raw.normalize("NFC");
	if (s.length > BROWSE_MAX_PATH) return undefined;
	if (/[\u0000-\u001f\u007f\\]/.test(s)) return undefined;
	if (s.startsWith("/") || s.startsWith("~") || /^[A-Za-z]:/.test(s)) return undefined;
	const parts = s.split("/");
	if (parts.length > BROWSE_MAX_DEPTH) return undefined;
	if (parts.some((p) => p === "" || p === "." || p === ".." || p.startsWith(".") || p.length > BROWSE_MAX_SEGMENT)) return undefined;
	return s;
}
