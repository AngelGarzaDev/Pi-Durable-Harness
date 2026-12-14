import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSubagentParents, recordSubagentParent, saveSubagentParents, type SubagentParents } from "../src/subagent-parents.ts";

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "pdw-subagent-parents-"));
}

test("subagent parents are empty when nothing is saved", () => {
	assert.deepEqual(loadSubagentParents(tempDir()), {});
});

test("subagent parents round-trip through subagent-parents.json", () => {
	const dir = tempDir();
	const parents: SubagentParents = {};
	recordSubagentParent(parents, "7", "2", "researcher");
	recordSubagentParent(parents, "9", "2", "oracle");
	saveSubagentParents(dir, parents);
	assert.deepEqual(loadSubagentParents(dir), {
		"7": { role: "researcher", parentId: "2" },
		"9": { role: "oracle", parentId: "2" },
	});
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

test("recordSubagentParent overwrites the same child with the latest spawn", () => {
	const parents: SubagentParents = {};
	recordSubagentParent(parents, "7", "2", "researcher");
	recordSubagentParent(parents, "7", "3", "planner");
	assert.deepEqual(parents, { "7": { role: "planner", parentId: "3" } });
});

test("a damaged or non-map subagent-parents.json loads as empty, and bad entries are dropped", () => {
	const dir = tempDir();
	writeFileSync(join(dir, "subagent-parents.json"), "{not json");
	assert.deepEqual(loadSubagentParents(dir), {});
	writeFileSync(join(dir, "subagent-parents.json"), JSON.stringify([{ role: "researcher", parentId: "2" }]));
	assert.deepEqual(loadSubagentParents(dir), {});
	writeFileSync(
		join(dir, "subagent-parents.json"),
		JSON.stringify({
			"5": { role: "reviewer", parentId: "1" },
			x: { role: "oracle", parentId: "1" },
			"6": { role: "", parentId: "1" },
			"7": { role: "oracle", parentId: "nope" },
			"8": { role: "oracle" },
			"9": "researcher",
		}),
	);
	assert.deepEqual(loadSubagentParents(dir), { "5": { role: "reviewer", parentId: "1" } });
});
