// The sidebar shows a pin button per folder and still supports drag reorder; the server accepts
// folder-pin, folder-move and folder-order. The up/down arrows were removed again on 2026-12-12
// at the user's request (dragging reorders the pinned list); the server keeps folder-move for
// already-open old pages.
// History: the pin/move buttons were removed on 2026-12-05 in favour of drag-only reorder
// (e83937e). The user reported the pin button missing on 2026-12-11 — dragging is mouse-only
// and undiscoverable — so the pin was restored (without the arrows in 2026-12-12) and drag now
// preserves pin membership instead of pinning every folder. These asserts flip the earlier pins deliberately.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const js = readFileSync(join(root, "public/app.js"), "utf8");
const server = readFileSync(join(root, "src/server.ts"), "utf8");
const router = readFileSync(join(root, "src/ws/router.ts"), "utf8");
const handlersFolders = readFileSync(join(root, "src/ws/handlers-folders.ts"), "utf8");

test("app.js renders a pin button per folder and no up/down move arrows", () => {
	assert.match(js, /pin\.className = "folder-plus folder-pin"/);
	assert.match(js, /type: "folder.pin", folder: group\.folder, pinned: !isPinned/);
	assert.match(js, /pin\.setAttribute\("aria-pressed", String\(isPinned\)\)/);
	// Card 4C deliberate flip: row appends the ⋯ wrap after pin/gear/+ (all three are hover/focus-only).
	// GUI audit flip: gear is appended conditionally (Unfiled rows have no folder settings), pin/plus/⋯ always.
	assert.match(js, /row\.append\(h, pin\);\s*if \(!isUnfiled\) row\.append\(gear\);\s*row\.append\(plus, moreWrap\);/);
	assert.doesNotMatch(js, /folder-move|folder-moves|\u25B2|\u25BC/);
});

test("Card 4C: the folder-row ⋯ menu wires the existing folder actions", () => {
	assert.match(js, /more\.className = "folder-plus folder-more"/);
	assert.match(js, /more\.setAttribute\("aria-haspopup", "menu"\)/);
	assert.match(js, /folderMenuItem\("Folder settings", \(\) => openWorkspace\(group\.folder\)\)/);
	assert.match(js, /folderMenuItem\("New chat", \(\) => \{ closeChatsDrawer\(false\); sendMsg\(\{ type: "chat.new", folder: group\.folder \}\); \}\)/);
	assert.match(js, /plus\.onclick = \(\) => \{ closeChatsDrawer\(false\); sendMsg\(\{ type: "chat.new", folder: group\.folder \}\); \};/);
	assert.match(js, /type: "folder.rename", folder: group\.folder, newFolder/);
	assert.match(js, /type: "folder.delete", folder: group\.folder/);
	assert.match(js, /closeOpenFolderMenu/);
});

test("the pin icon is a monochrome SVG like the gear and + glyphs, not the colour pin emoji", () => {
	assert.doesNotMatch(js, /u\{1F4CC\}/);
	assert.match(js, /pin\.append\(iconSvg\("pin"\)\)/);
	const css = readFileSync(join(root, "public/app.css"), "utf8");
	assert.match(css, /#chats button\.folder-pin svg \{[^}]*stroke: currentColor/);
	assert.match(css, /#chats button\.folder-pin\.on \{/);
	assert.doesNotMatch(css, /folder-move|folder-moves/);
});

test("app.js still makes folder rows draggable, and a drop keeps pin membership", () => {
	// GUI audit flip: dragging is disabled while a search filters the list (reorder would compute over hidden folders).
	assert.match(js, /row\.draggable = !searching;/);
	assert.match(js, /addEventListener\("dragstart"/);
	assert.match(js, /addEventListener\("drop"/);
	// A drop saves the pinned folders plus the dragged one (pinned at its dropped rank), in order —
	// not the whole visible order, which would pin every folder.
	assert.match(js, /const order = visible\.filter\(\(f\) => f === dragged \|\| appState.lastPinned\.includes\(f\)\)/);
	assert.match(js, /type: "folder.order", folders: order/);
});

test("app.js takes the pinned list from the chats message and orders the sidebar with it", () => {
	assert.match(js, /renderChats\(msg\.chats, msg\.granted, msg\.pinned\)/);
	assert.match(js, /orderFolderGroups\(groupByFolder\(appState.lastChats, appState.mainChatId\), appState.lastPinned\)/);
});

test("the server accepts folder.pin, folder.move and folder.order and sends the pinned list", () => {
	// PR2-4 flip: pin/move/order handlers moved to src/ws/handlers-folders.ts, routed in
	// src/ws/router.ts (folder.pin and folder.move share one handler behind two route keys).
	assert.match(router, /"folder.pin": handleFolderPin,/);
	assert.match(router, /"folder.move": handleFolderMove,/);
	assert.match(router, /"folder.order": handleFolderOrder,/);
	// F5-2 flip: chatList reads the reassigned field as ctx.folderPins (no local snapshot alias).
	assert.match(server, /pinned: ctx\.folderPins/);
});

test("folder rows show a grab cursor and a drop target style alongside the pin CSS", () => {
	const css = readFileSync(join(root, "public/app.css"), "utf8");
	assert.match(css, /#chats \.folder-row \{ cursor: grab/);
	assert.match(css, /\.folder-row\.drop-target/);
});

test("the server pin/order handlers accept folders chats actually use, including Unfiled chat-<id>", () => {
	// knownFolders()/chatUsesFolder deliberately excludes unfiled folders as workspace-dialog
	// targets, so pinning must not gate on it — the handlers derive the used set from the
	// visible chats. Pin flip (Arch C C1): the used set now comes from the sync chatRows()
	// helper instead of a first await chatList(), so each handler sends chatList only once.
	// PR2-4 flip: handlers moved to src/ws/handlers-folders.ts (socket.chatRows receivers);
	// the used-set derivation and its placement at each handler's head are unchanged.
	assert.match(handlersFolders, /handleFolderPinMove[\s\S]{0,600}socket\.chatRows\(\)/);
	assert.match(handlersFolders, /const used = new Set\(socket\.chatRows\(\)\.map\(\(c\) => c\.folder\)\)/);
	assert.match(handlersFolders, /handleFolderOrder[\s\S]{0,600}socket\.chatRows\(\)/);
});
