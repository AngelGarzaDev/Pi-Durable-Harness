import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// The GUI-written LAN allowlist file (LAN-GUI): the app container writes it on the shared
// egress-allow volume; the egress container mounts the same volume read-only and polls the
// file. Unset EGRESS_ALLOW_FILE (dev, tests) means no file sync: egress then stands on its
// EGRESS_ALLOW_CIDRS env default.
export function egressAllowFilePath(): string | undefined {
	const path = process.env.EGRESS_ALLOW_FILE;
	return path && path.trim() ? path : undefined;
}

function writeAtomic(path: string, data: string): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = path + ".tmp-" + process.pid;
	writeFileSync(tmp, data, "utf8");
	renameSync(tmp, path);
}

// Atomic publish: write a sibling temp file, then rename over the target, so the polling
// egress container only ever sees the old complete content or the new complete content.
export function writeEgressAllowFile(path: string, value: string): void {
	writeAtomic(path, value ? value + "\n" : "");
}

// The pre-save state of the allow file, for compensation when publishing the new ranges
// succeeds but the settings save itself fails: content null means the file was absent.
export type EgressAllowSnapshot = { content: string | null };

export function snapshotEgressAllowFile(path: string): EgressAllowSnapshot {
	try {
		return { content: readFileSync(path, "utf8") };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { content: null };
		throw error;
	}
}

export function restoreEgressAllowFile(path: string, snapshot: EgressAllowSnapshot): void {
	if (snapshot.content === null) rmSync(path, { force: true });
	else writeAtomic(path, snapshot.content);
}
