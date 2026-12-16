// Sidebar view models (public/views/sidebar-view.js): rail preference, sections, search filter, initials, folder options.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error browser module, plain JS
import * as s from "../public/views/sidebar-view.js";

const root = (id: number, title: string) => [{ id, title }, false];
const child = (id: number, title: string) => [{ id, title }, true];

test("parseRail is true only for the string \"1\"", () => {
	assert.equal(s.parseRail("1"), true);
	for (const value of ["0", "", " 1", "1 ", "true", null, undefined, 1, true]) {
		assert.equal(s.parseRail(value), false, String(value));
	}
});

test("rail constants", () => {
	assert.equal(s.RAIL_KEY, "pdw-chats-rail");
	assert.equal(s.RAIL_WIDTH, 56);
	assert.equal(s.NEW_FOLDER_OPTION, "__new__");
});

test("sidebarFolderLabel maps missing and chat-<digits> folders to Unfiled", () => {
	assert.equal(s.sidebarFolderLabel("chat-123"), "Unfiled");
	assert.equal(s.sidebarFolderLabel(""), "Unfiled");
	assert.equal(s.sidebarFolderLabel(null), "Unfiled");
	assert.equal(s.sidebarFolderLabel(undefined), "Unfiled");
	assert.equal(s.sidebarFolderLabel("work"), "work");
	assert.equal(s.sidebarFolderLabel("chat-abc"), "chat-abc");
});

test("sidebarSections partitions into Pinned then Folders, preserving order and counting pairs", () => {
	const groups = [
		{ folder: "play", chats: [root(1, "a")] },
		{ folder: "work", chats: [root(2, "b"), child(3, "b fork")] },
		{ folder: "home", chats: [root(4, "c"), root(5, "d")] },
		{ folder: "misc", chats: [root(6, "e")] },
	];
	const sections = s.sidebarSections(groups, ["work", "home"]);
	assert.equal(sections.length, 2);
	assert.deepEqual(
		sections.map((sec: any) => ({ key: sec.key, label: sec.label, count: sec.count, folders: sec.groups.map((g: any) => g.folder) })),
		[
			{ key: "pinned", label: "Pinned", count: 4, folders: ["work", "home"] },
			{ key: "folders", label: "Folders", count: 2, folders: ["play", "misc"] },
		],
	);
});

test("sidebarSections omits empty sections and empty input gives []", () => {
	assert.deepEqual(s.sidebarSections([], ["work"]), []);
	const groups = [{ folder: "work", chats: [root(1, "a")] }];
	assert.deepEqual(
		s.sidebarSections(groups, ["work"]).map((sec: any) => sec.label),
		["Pinned"],
	);
	assert.deepEqual(
		s.sidebarSections(groups, []).map((sec: any) => sec.label),
		["Folders"],
	);
});

test("filterSidebarGroups returns groups unchanged for an empty query", () => {
	const groups = [{ folder: "work", chats: [root(1, "Alpha")] }];
	assert.equal(s.filterSidebarGroups(groups, ""), groups);
	assert.equal(s.filterSidebarGroups(groups, "   "), groups);
	assert.equal(s.filterSidebarGroups(groups, null), groups);
});

test("filterSidebarGroups matches titles case-insensitively by substring", () => {
	const groups = [
		{ folder: "work", chats: [root(1, "Main Chat"), root(2, "other")] },
		{ folder: "play", chats: [root(3, "unrelated")] },
	];
	assert.deepEqual(s.filterSidebarGroups(groups, "MAIN"), [{ folder: "work", chats: [root(1, "Main Chat")] }]);
	assert.deepEqual(s.filterSidebarGroups(groups, "zzz"), []);
});

test("filterSidebarGroups keeps a whole group when the folder matches", () => {
	const groups = [{ folder: "Work Stuff", chats: [root(1, "alpha"), root(2, "beta")] }];
	assert.deepEqual(s.filterSidebarGroups(groups, "work"), groups);
	assert.deepEqual(s.filterSidebarGroups(groups, "WORK"), groups);
});

test("filterSidebarGroups matches chat-<digits> groups via the Unfiled label", () => {
	const groups = [
		{ folder: "chat-42", chats: [root(1, "alpha")] },
		{ folder: "", chats: [root(2, "beta")] },
		{ folder: "work", chats: [root(3, "gamma")] },
	];
	assert.deepEqual(s.filterSidebarGroups(groups, "unfile"), [
		{ folder: "chat-42", chats: [root(1, "alpha")] },
		{ folder: "", chats: [root(2, "beta")] },
	]);
});

test("filterSidebarGroups keeps a fork child of a matching root, drops it under a non-matching root", () => {
	const groups = [
		{
			folder: "work",
			chats: [
				root(1, "needle root"),
				child(2, "plain fork"),
				root(3, "other root"),
				child(4, "plain fork two"),
				root(5, "another"),
				child(6, "needle fork"),
			],
		},
	];
	assert.deepEqual(s.filterSidebarGroups(groups, "needle"), [
		{ folder: "work", chats: [root(1, "needle root"), child(2, "plain fork"), child(6, "needle fork")] },
	]);
});

test("filterSidebarGroups drops empty groups and does not mutate its input", () => {
	const groups = [
		{ folder: "work", chats: [root(1, "alpha"), child(2, "beta")] },
		{ folder: "play", chats: [root(3, "gamma")] },
	];
	const snapshot = JSON.parse(JSON.stringify(groups));
	const filtered = s.filterSidebarGroups(groups, "alp");
	assert.deepEqual(filtered, [{ folder: "work", chats: [root(1, "alpha"), child(2, "beta")] }]);
	assert.deepEqual(groups, snapshot);
	assert.notEqual(filtered[0], groups[0]);
	assert.notEqual(filtered[0].chats, groups[0].chats);
});

test("firstMatchId returns the first chat id, or null when there are no chats", () => {
	assert.equal(s.firstMatchId([{ folder: "work", chats: [root(7, "a"), root(8, "b")] }]), 7);
	assert.equal(s.firstMatchId([{ folder: "work", chats: [] }, { folder: "play", chats: [root(9, "c")] }]), 9);
	assert.equal(s.firstMatchId([]), null);
	assert.equal(s.firstMatchId([{ folder: "work", chats: [] }]), null);
});

test("chatInitials takes the first two words' first alphanumerics, with ? fallback", () => {
	assert.equal(s.chatInitials("main chat"), "MC");
	assert.equal(s.chatInitials("hello"), "H");
	assert.equal(s.chatInitials(""), "?");
	assert.equal(s.chatInitials(null), "?");
	assert.equal(s.chatInitials(undefined), "?");
	assert.equal(s.chatInitials("  two  words here"), "TW");
	assert.equal(s.chatInitials("!!! hi there"), "H");
});

test("folderOptions lists Unfiled, unique real folders in order, then the new-folder sentinel", () => {
	const groups = [
		{ folder: "work", chats: [root(1, "a")] },
		{ folder: "", chats: [root(2, "b")] },
		{ folder: "chat-42", chats: [root(3, "c")] },
		{ folder: "play", chats: [root(4, "d")] },
		{ folder: "work", chats: [root(5, "e")] },
		{ folder: "chat-abc", chats: [root(6, "f")] },
	];
	assert.deepEqual(s.folderOptions(groups), [
		{ value: "", label: "Unfiled" },
		{ value: "work", label: "work" },
		{ value: "play", label: "play" },
		{ value: "chat-abc", label: "chat-abc" },
		{ value: "__new__", label: "+ New folder…" },
	]);
	assert.equal(s.folderOptions(groups).at(-1).value, s.NEW_FOLDER_OPTION);
});

test("settingsFolderOptions dedupes folders, keeping first-seen group order", () => {
	const groups = [
		{ folder: "work", chats: [root(1, "a")] },
		{ folder: "play", chats: [root(2, "b")] },
		{ folder: "work", chats: [root(3, "c")] },
		{ folder: "home", chats: [root(4, "d")] },
		{ folder: "play", chats: [root(5, "e")] },
	];
	assert.deepEqual(s.settingsFolderOptions(groups), ["work", "play", "home"]);
});

test("settingsFolderOptions excludes \"\" and chat-<digits> but keeps chat-abc", () => {
	const groups = [
		{ folder: "", chats: [root(1, "a")] },
		{ folder: "chat-42", chats: [root(2, "b")] },
		{ folder: "chat-abc", chats: [root(3, "c")] },
		{ folder: "work", chats: [root(4, "d")] },
	];
	assert.deepEqual(s.settingsFolderOptions(groups), ["chat-abc", "work"]);
});

test("settingsFolderOptions empty input gives []", () => {
	assert.deepEqual(s.settingsFolderOptions([]), []);
});
