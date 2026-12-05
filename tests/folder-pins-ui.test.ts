// The sidebar shows a pin button per folder, up/down arrows on pinned folders, and the server accepts the pin messages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const js = readFileSync(join(root, "public/app.js"), "utf8");
const server = readFileSync(join(root, "src/server.ts"), "utf8");

test("app.js renders a pin button per folder and arrows only for pinned folders", () => {
	assert.match(js, /folder-pin/);
	assert.match(js, /type: "folder-pin", folder: group\.folder, pinned: !isPinned/);
	assert.match(js, /if \(isPinned\) \{[\s\S]*folder-move/);
	assert.match(js, /type: "folder-move", folder: group\.folder, dir/);
});

test("app.js takes the pinned list from the chats message and orders the sidebar with it", () => {
	assert.match(js, /renderChats\(msg\.chats, msg\.granted, msg\.pinned\)/);
	assert.match(js, /orderFolderGroups\(groupByFolder\(lastChats\), lastPinned\)/);
});

test("the server accepts folder-pin and folder-move and sends the pinned list", () => {
	assert.match(server, /msg\.type === "folder-pin" \|\| msg\.type === "folder-move"/);
	assert.match(server, /pinned: folderPins/);
});

test("the pin icon is a monochrome SVG like the gear and + glyphs, not the colour 📌 emoji", () => {
	assert.doesNotMatch(js, /u\{1F4CC\}/);
	assert.match(js, /pin\.append\(svg\)/);
	const css = readFileSync(join(root, "public/index.html"), "utf8");
	assert.match(css, /#chats button\.folder-pin svg \{[^}]*stroke: currentColor/);
});
