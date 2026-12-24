// Pin/Unpin lives in the Folder actions menu (not a row button); the sidebar still supports drag reorder; the server accepts
// folder-pin, folder-move and folder-order. The up/down arrows were removed again on 2026-12-12
// at the user's request (dragging reorders the pinned list); the server keeps folder-move for
// already-open old pages.
// 2026-12-18 flip (user request): the row gear/+ buttons are removed and Pin/Unpin moved
// into the Folder actions menu (it already repeated settings/new-chat); the server still
// accepts folder-pin for the menu item. These asserts flip the earlier pins deliberately.
// 2026-12-19 flip back for plus only (user request verbatim: "Let's move New Chat out of
// the Folder Actions menu and back as a plus icon in the folder row."): New chat is a row
// plus button again and the menu item is gone; gear (Folder settings) and pin stay in the
// menu only. The plus carries the same chat.new handler the menu item used.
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

test("app.js puts Pin/Unpin in the Folder actions menu and no gear/pin buttons on the row (2026-12-18 flip; plus restored 2026-12-19)", () => {
	// Pin/Unpin is a Folder actions menu item now (was a row button); the flipping
	// label carries the pinned state (no aria-pressed: invalid on role=menuitem).
	assert.match(js, /folderMenuItem\(isPinned \? "Unpin folder from top" : "Pin folder to top", \(\) => sendMsg\(\{ type: "folder\.pin", folder: group\.folder, pinned: !isPinned \}\)\)/);
	assert.doesNotMatch(js, /pinItem\.setAttribute\("aria-pressed"/);
	assert.doesNotMatch(js, /pin\.className = "folder-plus folder-pin"/);
	assert.doesNotMatch(js, /const pin = document\.createElement\("button"\)/);
	// 2026-12-19: the row appends the New chat plus then the Folder actions wrap
	// (pin/gear buttons stay gone; the plus is back, see Card 4C test below).
	assert.match(js, /row\.append\(h, plus, moreWrap\)/);
	assert.doesNotMatch(js, /row\.append\(h, pin/);
	assert.doesNotMatch(js, /row\.append\(h, gear/);
	assert.doesNotMatch(js, /folder-move|folder-moves|\u25B2|\u25BC/);
});

test("Card 4C: the folder-row ⋯ menu wires the existing folder actions", () => {
	assert.match(js, /more\.className = "folder-plus folder-more"/);
	assert.match(js, /more\.setAttribute\("aria-haspopup", "menu"\)/);
	assert.match(js, /folderMenuItem\("Folder settings", \(\) => openWorkspace\(group\.folder\)\)/);
	assert.doesNotMatch(js, /folderMenuItem\("New chat"/);
	assert.match(js, /const plus = document\.createElement\("button"\)/);
	assert.match(js, /plus\.className = "folder-plus"/);
	assert.match(js, /plus\.append\(iconSvg\("plus"\)\)/);
	assert.match(js, /plus\.title = "New chat in \/workspace\/" \+ group\.folder/);
	assert.match(js, /plus\.setAttribute\("aria-label", "New chat in " \+ group\.folder\)/);
	assert.match(js, /plus\.onclick = \(\) => \{ closeChatsDrawer\(false\); sendMsg\(\{ type: "chat.new", folder: group\.folder \}\); \}/);
	// 2026-12-19 flip: no gear row button (Folder settings is the menu item above).
	assert.doesNotMatch(js, /gear\.onclick/);
	assert.doesNotMatch(js, /const gear = document\.createElement\("button"\)/);
	assert.match(js, /type: "folder.rename", folder: group\.folder, newFolder/);
	assert.match(js, /type: "folder.delete", folder: group\.folder/);
	assert.match(js, /closeOpenFolderMenu/);
});

test("no pin row button, pin icon call or folder-pin CSS remains (2026-12-18 flip)", () => {
	assert.doesNotMatch(js, /u\{1F4CC\}/);
	assert.doesNotMatch(js, /iconSvg\("pin"\)/);
	assert.doesNotMatch(js, /iconSvg\("gear"\)/);
	// Plus is back on the row (2026-12-19); gear/pin glyphs stay gone.
	assert.match(js, /iconSvg\("plus"\)/);
	const css = readFileSync(join(root, "public/app.css"), "utf8");
	assert.doesNotMatch(css, /folder-pin/);
	assert.doesNotMatch(css, /folder-move|folder-moves/);
});

test("app.js still makes folder rows draggable, and a drop keeps pin membership", () => {
	// Draggable except during search: a search shows a filtered subset, and reordering
	// from it would compute the drop order over hidden folders (GUI audit guard).
	assert.match(js, /row\.draggable = !searching;/);
	assert.match(js, /addEventListener\("dragstart"/);
	assert.match(js, /addEventListener\("drop"/);
	// A drop saves the pinned folders plus the dragged one (pinned at its dropped rank), in order —
	// not the whole visible order, which would pin every folder.
	assert.match(js, /const order = visible\.filter\(\(f\) => f === dragged \|\| appState.lastPinned\.includes\(f\)\)/);
	assert.match(js, /type: "folder.order", folders: order/);
});

test("app.js takes the pinned list from the chats message and orders the sidebar with it", () => {
	// CHAT-REORDER flip (same strength): renderChats also carries msg.chatOrder.
	assert.match(js, /renderChats\(msg\.chats, msg\.granted, msg\.pinned, msg\.chatOrder\)/);
	assert.match(js, /orderFolderGroups\(groupByFolder\(appState\.lastChats, appState\.mainChatId, appState\.lastChatOrder\), appState\.lastPinned\)/);
});

test("the server accepts folder.pin, folder.move and folder.order and sends the pinned list", () => {
	// PR2-4 flip: pin/move/order handlers moved to src/ws/handlers-folders.ts, routed in
	// src/ws/router.ts (folder.pin and folder.move share one handler behind two route keys).
	assert.match(router, /"folder.pin": handleFolderPin,/);
	assert.match(router, /"folder.move": handleFolderMove,/);
	assert.match(router, /"folder.order": handleFolderOrder,/);
	assert.match(router, /"chat.order": handleChatOrder,/);
	assert.match(server, /chatOrder: ctx\.chatOrder/);
	// F5-2 flip: chatList reads the reassigned field as ctx.folderPins (no local snapshot alias).
	assert.match(server, /pinned: ctx\.folderPins/);
});

test("folder rows show a grab cursor and a drop target style", () => {
	const css = readFileSync(join(root, "public/app.css"), "utf8");
	assert.match(css, /#chats \.folder-row \{ cursor: grab/);
	assert.match(css, /\.folder-row\.drop-target/);
	assert.match(css, /#chats \.chat-row\[draggable="true"\] \{ cursor: grab; \}/, "draggable chat rows (PLAN CHAT-REORDER) show the same grab cursor");
	assert.match(css, /#chats \.chat-row\.drop-target \{ box-shadow: inset 0 2px 0 var\(--text\); \}/);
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
