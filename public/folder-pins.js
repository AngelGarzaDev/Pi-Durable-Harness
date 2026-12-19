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

// (setPinned/movePinned browser mirrors removed in the GUI audit: pin/unpin is a server
// round-trip (folder.pin) and reorder rides folder dragging; the server-side
// pinnedSet/pinnedMove in src/folders/folder-pins.ts are the live implementations.)
