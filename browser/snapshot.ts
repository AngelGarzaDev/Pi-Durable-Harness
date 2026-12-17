// Recursive content snapshot of a work dir, keyed by path relative to the ROOT dir.
// (The old inline version keyed by the immediate parent dir, so sub/a.png and a.png
// collided on the same key and nested artifacts came back with flattened paths.)
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/** Map of root-relative file path ("sub/a.png") -> sha256 hex, for files up to `maxBytes`. Unreadable entries are skipped. */
export function snapshotDir(root: string, maxBytes: number): Map<string, string> {
	const out = new Map<string, string>();
	const walk = (dir: string): void => {
		let entries: string[] = [];
		try { entries = readdirSync(dir); } catch { return; }
		for (const e of entries) {
			const p = join(dir, e);
			try {
				const st = statSync(p);
				if (st.isDirectory()) walk(p);
				else if (st.isFile() && st.size <= maxBytes) out.set(relative(root, p).split(sep).join("/"), createHash("sha256").update(readFileSync(p)).digest("hex"));
			} catch { /* ignore racing files */ }
		}
	};
	walk(root);
	return out;
}
