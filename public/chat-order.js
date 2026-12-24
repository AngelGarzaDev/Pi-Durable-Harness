// Order of the chat list: newest first (reverse chronological). Chat ids come from storage in creation order, so sorting by id descending is newest-first.
// A fork (child chat) is listed right under the chat it was branched from, also newest first.
// The main chat (mainId, when given) is the exception: it always sorts last among its siblings, so it sits
// at the bottom of the list, out of the way (it is only a fallback landing chat now).
// Manual order (PLAN CHAT-REORDER, drag within a folder): manualIds is the folder's saved root order.
// Roots not in it (new chats) keep newest-first and go first, then the listed roots in saved order, then
// the main root last. Forks are never reordered by the manual list: each follows its parent as below.
// No manualIds (or an empty list) is exactly the default order above.
export function orderChats(chats, mainId, manualIds) {
	const byId = new Map(chats.map((c) => [c.id, c]));
	const byNewest = (a, b) => b.id - a.id;
	const kids = new Map();
	const roots = [];
	for (const c of [...chats].sort(byNewest)) {
		if (c.parentId && byId.has(c.parentId)) {
			if (!kids.has(c.parentId)) kids.set(c.parentId, []);
			kids.get(c.parentId).push(c);
		} else roots.push(c);
	}
	if (Array.isArray(manualIds) && manualIds.length > 0) {
		const rootById = new Map(roots.map((c) => [c.id, c]));
		const listed = [];
		const seen = new Set();
		for (const id of manualIds) {
			const c = rootById.get(id);
			if (c && c.id !== mainId && !seen.has(id)) { seen.add(id); listed.push(c); }
		}
		const unlisted = roots.filter((c) => c.id !== mainId && !seen.has(c.id));
		const mainRoot = roots.filter((c) => c.id === mainId);
		roots.length = 0;
		roots.push(...unlisted, ...listed, ...mainRoot);
	} else {
		// Main last: move the main root (and only it) to the end of the roots, keeping the rest newest-first.
		const mainIdx = mainId === undefined || mainId === null ? -1 : roots.findIndex((c) => c.id === mainId);
		if (mainIdx >= 0) roots.push(roots.splice(mainIdx, 1)[0]);
	}
	const out = [];
	const walk = (c, child) => {
		out.push([c, child]);
		for (const k of kids.get(c.id) ?? []) walk(k, true);
	};
	for (const r of roots) walk(r, false);
	return out;
}

// Sidebar groups: one group per folder, then the chats with no folder. Folders are ordered by their newest chat
// (newest first); the no-folder group comes last. Within a group, orderChats applies (forks under their parent).
// A chat's folder is c.folder ("" or missing = no folder). Forks share their parent's folder, so they stay together.
export const NO_FOLDER = "";
// Long folder lists show only this many chats until the person expands them. The open chat is always shown.
export const CHAT_PREVIEW_COUNT = 3;
// The pairs to render for one group: all of them when expanded or short, otherwise the first CHAT_PREVIEW_COUNT
// plus the open chat when it sits beyond them. Returns the pairs and how many stay hidden.
export function visibleChatPairs(pairs, openId, expanded) {
	if (expanded || pairs.length <= CHAT_PREVIEW_COUNT) return { pairs, hidden: 0 };
	const visible = pairs.filter((pair, i) => i < CHAT_PREVIEW_COUNT || pair[0].id === openId);
	return { pairs: visible, hidden: pairs.length - visible.length };
}
export function groupByFolder(chats, mainId, chatOrderByFolder) {
	const groups = new Map();
	for (const c of chats) {
		const key = c.folder || NO_FOLDER;
		if (!groups.has(key)) groups.set(key, []);
		groups.get(key).push(c);
	}
	const newest = (list) => Math.max(...list.map((c) => c.id));
	return [...groups.entries()]
		.sort(([ka, la], [kb, lb]) => Number(ka === NO_FOLDER) - Number(kb === NO_FOLDER) || newest(lb) - newest(la)) // PR7-6 checkJs: Number(true)===1, identical order
		.map(([folder, list]) => ({ folder, chats: orderChats(list, mainId, chatOrderByFolder ? chatOrderByFolder[folder] : undefined) }));
}
