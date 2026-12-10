// The sidebar has no pin/move buttons: folders are reordered by dragging the row, and the server accepts folder-order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const js = readFileSync(join(root, "public/app.js"), "utf8");
const server = readFileSync(join(root, "src/server.ts"), "utf8");

test("app.js renders no pin/move buttons and makes folder rows draggable", () => {
	assert.doesNotMatch(js, /folder-pin"/);
	assert.doesNotMatch(js, /folder-move"/);
	assert.match(js, /row\.draggable = true/);
	assert.match(js, /addEventListener\("dragstart"/);
	assert.match(js, /addEventListener\("drop"/);
	assert.match(js, /type: "folder-order", folders: order/);
});

test("app.js takes the pinned list from the chats message and orders the sidebar with it", () => {
	assert.match(js, /renderChats\(msg\.chats, msg\.granted, msg\.pinned\)/);
	assert.match(js, /orderFolderGroups\(groupByFolder\(lastChats, mainChatId\), lastPinned\)/);
});

test("the server accepts folder-order and sends the pinned list", () => {
	assert.match(server, /msg\.type === "folder-order"/);
	assert.match(server, /pinned: folderPins/);
});

test("folder rows show a grab cursor and a drop target style, and no pin-icon CSS remains", () => {
	const css = readFileSync(join(root, "public/index.html"), "utf8");
	assert.doesNotMatch(css, /button\.folder-pin/);
	assert.doesNotMatch(css, /button\.folder-move/);
	assert.match(css, /#chats \.folder-row \{ cursor: grab/);
	assert.match(css, /\.folder-row\.drop-target/);
});
