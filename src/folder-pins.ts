import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FOLDER_RE } from "../shared/confine.js";

// Pinned folders (sidebar). Stored as an ordered list of folder names in DATA_DIR/folder-pins.json; the order is the
// order shown at the top of the sidebar. Only names that look like folder names are kept; a bad file loads as empty.
const NAME = FOLDER_RE;
export const MAX_PINNED = 100;

export function cleanPins(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	for (const n of raw) {
		if (typeof n === "string" && NAME.test(n) && !out.includes(n)) out.push(n);
		if (out.length >= MAX_PINNED) break;
	}
	return out;
}

export function loadFolderPins(dataDir: string): string[] {
	try {
		return cleanPins(JSON.parse(readFileSync(join(dataDir, "folder-pins.json"), "utf8")));
	} catch {
		return [];
	}
}

export function saveFolderPins(dataDir: string, pins: string[]): void {
	mkdirSync(dataDir, { recursive: true });
	const path = join(dataDir, "folder-pins.json");
	writeFileSync(`${path}.tmp`, JSON.stringify(cleanPins(pins), null, 2));
	renameSync(`${path}.tmp`, path);
}

// Pure list operations, shared with the browser (public/folder-pins.js). Kept here so the server can check a move.
export function pinnedSet(pins: string[], folder: string, on: boolean): string[] {
	const without = pins.filter((f) => f !== folder);
	return on ? [...without, folder].slice(0, MAX_PINNED) : without;
}

export function pinnedMove(pins: string[], folder: string, dir: -1 | 1): string[] {
	const i = pins.indexOf(folder);
	const j = i + dir;
	if (i < 0 || j < 0 || j >= pins.length) return pins.slice();
	const out = pins.slice();
	[out[i], out[j]] = [out[j], out[i]];
	return out;
}
