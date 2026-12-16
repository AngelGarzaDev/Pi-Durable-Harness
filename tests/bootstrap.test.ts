// Arch F5-1 pins: the pre-harness stage order inside src/bootstrap.ts, and the server.ts
// call-site order (bootstrapPreHarness before openHarness, whose closures capture pre only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const bootstrap = readFileSync(join(root, "src", "bootstrap.ts"), "utf8");
const server = readFileSync(join(root, "src", "server.ts"), "utf8");

test("F5-1: bootstrapPreHarness stages run in order (backend < folder-migration < retire < folder load < subagent parents < conversation index)", () => {
	const chain = [
		"sharedChatStateBackend(",
		"migrateFolderlessChats(",
		"retireChatStateLegacy(",
		"loadChatFolders(",
		"loadSubagentParents(",
		"new ConversationIndex(",
	];
	let prev = -1;
	for (const mark of chain) {
		const at = bootstrap.indexOf(mark);
		assert.ok(at > prev, `${mark} must appear after the previous bootstrap stage (prev=${prev}, at=${at})`);
		prev = at;
	}
});

test("F5-1: server awaits bootstrapPreHarness before openHarness, and the openHarness arguments read no ctx", () => {
	const bootAt = server.indexOf("await bootstrapPreHarness(");
	const openAt = server.indexOf("await openHarness(");
	assert.ok(bootAt > 0 && openAt > bootAt, "bootstrapPreHarness is awaited before openHarness runs its resume closures");
	const argsEnd = server.indexOf("}, pre.harnessSettings);", openAt);
	assert.ok(argsEnd > openAt, "openHarness receives the pre.harnessSettings bundle");
	const args = server.slice(openAt, argsEnd);
	assert.ok(!args.includes("ctx."), "pre-harness closures capture pre only, never ctx (TDZ rule)");
});
