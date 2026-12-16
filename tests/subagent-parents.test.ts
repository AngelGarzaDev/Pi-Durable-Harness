import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSubagentParents, pruneSubagentParents, recordSubagentParent, removeSubagentParents, saveSubagentParents, type SubagentParents } from "../src/chats/subagent-parents.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pdw-subagent-parents-"));
}

test("subagent parents are empty when nothing is saved", () => {
	const dir = tempDir();
	try {
		assert.deepEqual(loadSubagentParents(dir), {});
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("subagent parents round-trip through subagent-parents.json", () => {
	const dir = tempDir();
	try {
		// B4b flip: persistence is asserted at backend level (loadKind rows + public load),
		// not via the legacy subagent-parents.json file, which is now read only on migration.
		const backend = sharedChatStateBackend(dir);
		const parents: SubagentParents = {};
		recordSubagentParent(parents, "7", "2", "researcher");
		recordSubagentParent(parents, "9", "2", "oracle");
		saveSubagentParents(dir, parents, backend);
		assert.deepEqual(backend.loadKind("subagentParents"), new Map<string, unknown>([
			["7", { role: "researcher", parentId: "2" }],
			["9", { role: "oracle", parentId: "2" }],
		]), "parents persist as subagentParents backend rows");
		assert.deepEqual(loadSubagentParents(dir, backend), {
			"7": { role: "researcher", parentId: "2" },
			"9": { role: "oracle", parentId: "2" },
		});
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("Card 4E wiring: open payload carries subagent, banner exists, and no instruction-sniffing helper crept back", () => {
	const root = join(import.meta.dirname, "..");
	const server = readFileSync(join(root, "src", "server.ts"), "utf8");
	assert.match(server, /subagent: subagentParents\[String\(conv\.id\)\] \?\? null/, "the open payload reports the recorded {role,parentId} (or null)");
	const html = readFileSync(join(root, "public", "index.html"), "utf8");
	assert.match(html, /id="subagentbanner"/, "banner strip exists above the transcript");
	assert.match(html, /id="subagentparent"/, "back-to-parent button exists");
	const appJs = readFileSync(join(root, "public", "app.js"), "utf8");
	assert.match(appJs, /msg\.subagent && msg\.subagent\.parentId/, "the open handler shows the banner for delegate children");
	assert.match(appJs, /Subagent chat —/, "banner text names the role");
	for (const dir of ["src", "public"]) {
		const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
		for (const f of walk(join(root, dir)).filter((f) => /\.(ts|js)$/.test(f))) {
			assert.doesNotMatch(readFileSync(f, "utf8"), /delegateRoleFromInstructions/, `${f}: role comes from the spawn edge, never instruction sniffing (Card 4E)`);
		}
	}
});

test("removeSubagentParents removes by key only and never cascades to children of a removed parent (bug H)", () => {
	const parents: SubagentParents = {
		"7": { role: "researcher", parentId: "2" },
		"9": { role: "oracle", parentId: "7" },
		"11": { role: "planner", parentId: "2" },
	};
	assert.equal(removeSubagentParents(parents, new Set(["7"])), true);
	// Chat delete is a soft-hide: child 9 still exists and keeps its banner/link to the hidden parent 7.
	assert.deepEqual(parents, {
		"9": { role: "oracle", parentId: "7" },
		"11": { role: "planner", parentId: "2" },
	}, "the deleted parent's own key is gone, but its surviving child's entry is intact");
	assert.equal(removeSubagentParents(parents, new Set(["999"])), false, "no unknown id removed -> not changed");
	assert.equal(removeSubagentParents(parents, []), false);
});

test("pruneSubagentParents drops unknown children and unknown parents, keeps fully-known entries (bug H)", () => {
	const parents: SubagentParents = {
		"7": { role: "researcher", parentId: "2" },
		"9": { role: "oracle", parentId: "404" },
		"11": { role: "planner", parentId: "2" },
	};
	// Known = every conversation id (hidden/task-owned included); 404 is hard-gone and 11 is unknown here.
	assert.equal(pruneSubagentParents(parents, new Set(["2", "7", "9"])), true);
	assert.deepEqual(parents, { "7": { role: "researcher", parentId: "2" } }, "unknown child 11 and unknown-parent entry 9 are dropped, the fully-known entry stays");
	assert.equal(pruneSubagentParents(parents, new Set(["2", "7"])), false, "everything left is known -> not changed");
	assert.equal(pruneSubagentParents(parents, new Set<string>()), true, "empty known set drops every entry");
	assert.deepEqual(parents, {});
});

test("recordSubagentParent overwrites the same child with the latest spawn", () => {
	const parents: SubagentParents = {};
	recordSubagentParent(parents, "7", "2", "researcher");
	recordSubagentParent(parents, "7", "3", "planner");
	assert.deepEqual(parents, { "7": { role: "planner", parentId: "3" } });
});

test("a damaged or non-map subagent-parents.json loads as empty, and bad entries are dropped", () => {
	// B4b flip: fresh dir per shape (first load seals migration for a dir, so sequential
	// rewrites of one legacy file would be ignored) and reads go through the public loader.
	const shapes: Array<[string, SubagentParents]> = [
		["{not json", {}],
		[JSON.stringify([{ role: "researcher", parentId: "2" }]), {}],
		[
			JSON.stringify({
				"5": { role: "reviewer", parentId: "1" },
				x: { role: "oracle", parentId: "1" },
				"6": { role: "", parentId: "1" },
				"7": { role: "oracle", parentId: "nope" },
				"8": { role: "oracle" },
				"9": "researcher",
			}),
			{ "5": { role: "reviewer", parentId: "1" } },
		],
	];
	for (const [content, expected] of shapes) {
		const dir = tempDir();
		writeFileSync(join(dir, "subagent-parents.json"), content);
		try {
			assert.deepEqual(loadSubagentParents(dir), expected);
		} finally {
			closeSharedChatStateBackend(dir);
		}
	}
});
