// Sidebar view models (Phase 5, Card 5A). Pure helpers, so tests can load this file without a browser:
// the rail preference, folder labels, Pinned/Folders sections, search filtering over folder groups,
// first-match lookup, rail initials and the folder picker options. DOM wiring lands in later cards.
// Groups are { folder, chats } objects where chats are [chat, isChild] pairs (see chat-order.js).

export const RAIL_KEY = "pdw-chats-rail";
export const RAIL_WIDTH = 56;
export const NEW_FOLDER_OPTION = "__new__";

export function parseRail(value) {
	return value === "1";
}

// Folder label for the sidebar: chats without a real folder sit in server folders named
// chat-<digits> (or no folder at all) and read "Unfiled"; any other folder is shown as-is.
export function sidebarFolderLabel(folder) {
	if (!folder || /^chat-\d+$/.test(folder)) return "Unfiled";
	return folder;
}

// Partition groups into Pinned (folder named in pinned) then Folders, preserving input order within
// each section. Each section is { key, label, count, groups } with count the total chat pairs in it;
// a section with no groups is omitted.
export function sidebarSections(groups, pinned) {
	const pinnedList = Array.isArray(pinned) ? pinned : [];
	const pinnedGroups = [];
	const folderGroups = [];
	for (const group of groups ?? []) {
		if (pinnedList.includes(group.folder)) pinnedGroups.push(group);
		else folderGroups.push(group);
	}
	const sections = [];
	if (pinnedGroups.length > 0) {
		sections.push({ key: "pinned", label: "Pinned", count: pinnedGroups.reduce((sum, g) => sum + g.chats.length, 0), groups: pinnedGroups });
	}
	if (folderGroups.length > 0) {
		sections.push({ key: "folders", label: "Folders", count: folderGroups.reduce((sum, g) => sum + g.chats.length, 0), groups: folderGroups });
	}
	return sections;
}

// Filter groups by a search query (case-insensitive substring). A folder match — against the folder
// name or its sidebar label, so "unfile" finds chat-<digits> groups — keeps the whole group. Otherwise
// a chat is kept when its title matches, and a fork child is also kept when its root chat matched.
// Groups with no kept chats are dropped. The input groups and arrays are never mutated.
export function filterSidebarGroups(groups, query) {
	const q = String(query ?? "").trim().toLowerCase();
	if (!q) return groups;
	const out = [];
	for (const group of groups ?? []) {
		const folderText = String(group.folder || "").toLowerCase();
		const labelText = String(sidebarFolderLabel(group.folder)).toLowerCase();
		if (folderText.includes(q) || labelText.includes(q)) {
			out.push(group);
			continue;
		}
		const chats = [];
		let rootKept = false;
		for (const pair of group.chats ?? []) {
			const titleMatches = String(pair[0]?.title ?? "").toLowerCase().includes(q);
			if (!pair[1]) {
				rootKept = titleMatches;
				if (titleMatches) chats.push(pair);
			} else if (titleMatches || rootKept) {
				chats.push(pair);
			}
		}
		if (chats.length > 0) out.push({ folder: group.folder, chats });
	}
	return out;
}

// Id of the first chat in the first group that has any chats (the search Enter target), else null.
export function firstMatchId(groups) {
	for (const group of groups ?? []) {
		if (group.chats && group.chats.length > 0) return group.chats[0][0].id;
	}
	return null;
}

// Rail button initials: the first alphanumeric character of each of the first two whitespace-separated
// words in the title, uppercased; "?" when the title yields none.
export function chatInitials(title) {
	const words = String(title ?? "").split(/\s+/).filter(Boolean).slice(0, 2);
	let initials = "";
	for (const word of words) {
		const match = word.match(/[A-Za-z0-9]/);
		if (match) initials += match[0].toUpperCase();
	}
	return initials || "?";
}

// Options for the folder picker: Unfiled first, then each real folder in first-appearance order
// (excluding "" and chat-<digits> folders), then the "+ New folder…" sentinel last.
export function folderOptions(groups) {
	const seen = new Set();
	const options = [{ value: "", label: "Unfiled" }];
	for (const group of groups ?? []) {
		const folder = group.folder;
		if (!folder || /^chat-\d+$/.test(folder) || seen.has(folder)) continue;
		seen.add(folder);
		options.push({ value: folder, label: folder });
	}
	options.push({ value: NEW_FOLDER_OPTION, label: "+ New folder…" });
	return options;
}

// Real folder names for the Settings folder picker: each real folder in first-appearance order
// (excluding "" and chat-<digits> folders), deduped. Unlike folderOptions there is no Unfiled
// entry or new-folder sentinel — Settings lists folders only.
export function settingsFolderOptions(groups) {
	const seen = new Set();
	const options = [];
	for (const group of groups ?? []) {
		const folder = group.folder;
		if (!folder || /^chat-\d+$/.test(folder) || seen.has(folder)) continue;
		seen.add(folder);
		options.push(folder);
	}
	return options;
}
