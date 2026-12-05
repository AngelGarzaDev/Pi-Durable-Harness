// Pinned folders: they sit at the top of the sidebar, in the order the person chose.
// Pure helpers (no DOM), so they can be tested in node. `pinned` is the saved list of folder names, in order.
import { NO_FOLDER } from "./chat-order.js";

// Orders folder groups from groupByFolder: pinned folders first, in `pinned` order (names no longer present are
// skipped); the rest keep their order (newest first); the no-folder group stays last.
export function orderFolderGroups(groups, pinned) {
	const byName = new Map(groups.map((g) => [g.folder, g]));
	const pinnedGroups = [];
	for (const name of pinned) {
		const g = byName.get(name);
		if (g && name !== NO_FOLDER) pinnedGroups.push(g);
	}
	const pinnedSet = new Set(pinnedGroups.map((g) => g.folder));
	const rest = groups.filter((g) => !pinnedSet.has(g.folder));
	return [...pinnedGroups, ...rest];
}

// Pins or unpins a folder. Pinning appends it at the end of the pinned list; unpinning removes it.
export function setPinned(pinned, folder, on) {
	const without = pinned.filter((f) => f !== folder);
	return on ? [...without, folder] : without;
}

// Moves a pinned folder one place up (dir -1) or down (dir +1). Anything that would leave the list is a no-op.
export function movePinned(pinned, folder, dir) {
	const i = pinned.indexOf(folder);
	const j = i + dir;
	if (i < 0 || j < 0 || j >= pinned.length) return pinned.slice();
	const out = pinned.slice();
	[out[i], out[j]] = [out[j], out[i]];
	return out;
}
