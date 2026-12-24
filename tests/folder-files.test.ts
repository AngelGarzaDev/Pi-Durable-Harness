// FOLDER-FILES: browse-path validation plus wiring pins for the folder file browser endpoints and panel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateBrowsePath } from "../src/http/folder-files.js";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const lineWith = (src: string, needle: string) => src.split("\n").find((l) => l.includes(needle)) ?? "";

test("validateBrowsePath accepts relative paths and refuses escapes and dot-segments", () => {
	assert.equal(validateBrowsePath(null), "");
	assert.equal(validateBrowsePath(undefined), "");
	assert.equal(validateBrowsePath(""), "");
	assert.equal(validateBrowsePath("docs"), "docs");
	assert.equal(validateBrowsePath("docs/a b.txt"), "docs/a b.txt");
	assert.equal(validateBrowsePath("a+b(c).txt"), "a+b(c).txt");
	assert.equal(validateBrowsePath("a..b/c"), "a..b/c");
	for (const bad of ["../x", "a/../b", "a/./b", ".git/config", ".hidden", "a//b", "a/", "/abs", "~/x", "C:/x", "a\\b", "a\u0000b"]) {
		assert.equal(validateBrowsePath(bad), undefined, JSON.stringify(bad));
	}
	assert.equal(validateBrowsePath(Array(33).fill("d").join("/")), undefined, "depth over 32 refused");
	assert.equal(validateBrowsePath("x".repeat(256)), undefined, "segment over 255 refused");
});

test("the folder-files endpoints sit behind the session gate, before the static fallthrough", () => {
	const server = read("src/server.ts");
	const listAt = server.indexOf('url.pathname === "/folder-files"');
	const downloadAt = server.indexOf('url.pathname === "/folder-files/download"');
	const staticAt = server.indexOf("PUBLIC_FILES.has(name)");
	assert.ok(listAt > -1 && downloadAt > -1, "both routes registered");
	assert.ok(listAt < staticAt && downloadAt < staticAt, "routes registered before the static fallthrough");
	assert.ok(server.includes("handleFolderFilesList"), "list handler exists");
	assert.ok(server.includes("handleFolderFilesDownload"), "download handler exists");
	assert.ok(server.includes("noFollow: true"), "downloads open the reader with noFollow");
	assert.ok(server.includes('validateBrowsePath(url.searchParams.get("path"))'), "the path param is validated");
});

test("listDir is implemented end to end: remote env, runner allowlists, checked worker op", () => {
	const remote = read("src/lib/remote-env.ts");
	assert.ok(remote.includes("listDir(path: string, context: Context)"), "RemoteExecutionEnv implements listDir");
	assert.ok(!remote.includes("listDir = notSupported"), "listDir is no longer refused");
	const runner = read("runner/server.ts");
	assert.ok(lineWith(runner, "FILE_METHODS").includes('"listDir"'), "runner FILE_METHODS allows listDir");
	assert.ok(lineWith(runner, "PATH_METHODS").includes('"listDir"'), "runner PATH_METHODS path-checks listDir");
	const worker = read("runner/file-worker.ts");
	assert.ok(worker.includes('case "listDir": return encodeResult(checkedList(args[0]));'), "worker dispatches listDir to the checked listing");
	assert.ok(worker.includes("refusing to read through a symlinked path"), "readerOpen refuses symlinked components under noFollow");
});

test("the sidebar folder menu opens the file browser panel", () => {
	const app = read("public/app.js");
	assert.ok(app.includes("Browse files"), "folder menu has a Browse files item");
	assert.ok(app.includes("openFolderFiles(group.folder"), "the menu item opens the browser for that folder");
	assert.ok(app.includes("/folder-files/download?"), "file rows download through the endpoint");
	assert.ok(app.includes("uploadFile(file, ffQuery(), rel)"), "uploads reuse the existing upload helper into the browsed directory");
	const html = read("public/index.html");
	for (const id of ["folderfiles", "ff-title", "ff-close", "ff-up", "ff-path", "ff-upload", "ff-input", "ff-list", "ff-status"]) {
		assert.ok(html.includes('id="' + id + '"'), "panel has #" + id);
	}
});
