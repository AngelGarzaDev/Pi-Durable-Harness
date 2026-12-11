// The sidebar shows a pin button per folder (plus up/down arrows on pinned folders) and still
// supports drag reorder; the server accepts folder-pin, folder-move and folder-order.
// History: the pin/move buttons were removed on 2026-12-05 in favour of drag-only reorder
// (e83937e). The user reported the pin button missing on 2026-12-11 — dragging is mouse-only
// and undiscoverable — so the buttons are restored and drag now preserves pin membership
// instead of pinning every folder. These asserts flip the 2026-12-05 removal pins deliberately.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const js = readFileSync(join(root, "public/app.js"), "utf8");
const server = readFileSync(join(root, "src/server.ts"), "utf8");

test("app.js renders a pin button per folder and arrows only for pinned folders", () => {
	assert.match(js, /pin\.className = "folder-plus folder-pin"/);
	assert.match(js, /type: "folder-pin", folder: group\.folder, pinned: !isPinned/);
	assert.match(js, /pin\.setAttribute\("aria-pressed", String\(isPinned\)\)/);
	assert.match(js, /row\.append\(h, pin, gear, plus\)/);
	assert.match(js, /type: "folder-move", folder: group\.folder, dir/);
	assert.match(js, /pinIndex === 0/, "the up arrow is disabled for the first pinned folder");
	assert.match(js, /pinIndex === lastPinned\.length - 1/, "the down arrow is disabled for the last pinned folder");
});

test("the pin icon is a monochrome SVG like the gear and + glyphs, not the colour pin emoji", () => {
	assert.doesNotMatch(js, /u\{1F4CC\}/);
	assert.match(js, /pin\.append\(svg\)/);
	const css = readFileSync(join(root, "public/index.html"), "utf8");
	assert.match(css, /#chats button\.folder-pin svg \{[^}]*stroke: currentColor/);
	assert.match(css, /#chats button\.folder-pin\.on \{/);
	assert.match(css, /#chats button\.folder-move:disabled \{ opacity: \.25; \}/);
});

test("app.js still makes folder rows draggable, and a drop keeps pin membership", () => {
	assert.match(js, /row\.draggable = true/);
	assert.match(js, /addEventListener\("dragstart"/);
	assert.match(js, /addEventListener\("drop"/);
	// A drop saves the pinned folders plus the dragged one (pinned at its dropped rank), in order —
	// not the whole visible order, which would pin every folder.
	assert.match(js, /const order = visible\.filter\(\(f\) => f === dragged \|\| lastPinned\.includes\(f\)\)/);
	assert.match(js, /type: "folder-order", folders: order/);
});

test("app.js takes the pinned list from the chats message and orders the sidebar with it", () => {
	assert.match(js, /renderChats\(msg\.chats, msg\.granted, msg\.pinned\)/);
	assert.match(js, /orderFolderGroups\(groupByFolder\(lastChats, mainChatId\), lastPinned\)/);
});

test("the server accepts folder-pin, folder-move and folder-order and sends the pinned list", () => {
	assert.match(server, /msg\.type === "folder-pin" \|\| msg\.type === "folder-move"/);
	assert.match(server, /msg\.type === "folder-order"/);
	assert.match(server, /pinned: folderPins/);
});

test("folder rows show a grab cursor and a drop target style alongside the pin CSS", () => {
	const css = readFileSync(join(root, "public/index.html"), "utf8");
	assert.match(css, /#chats \.folder-row \{ cursor: grab/);
	assert.match(css, /\.folder-row\.drop-target/);
});

test("the server pin/order handlers accept folders chats actually use, including Unfiled chat-<id>", () => {
	// knownFolders()/chatUsesFolder deliberately excludes unfiled folders as workspace-dialog
	// targets, so pinning must not gate on it — the handlers derive the used set from chatList.
	assert.match(server, /msg\.type === "folder-pin" \|\| msg\.type === "folder-move"\) \{[\s\S]{0,600}chatList\(\)/);
	assert.match(server, /const used = new Set\(\(await chatList\(\)\)\.chats\.map\(\(c\) => c\.folder\)\)/);
	assert.match(server, /msg\.type === "folder-order"\) \{[\s\S]{0,600}chatList\(\)/);
});
