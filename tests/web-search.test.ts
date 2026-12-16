// The web search built-in: Pi's pi-web-access run by the RUNNER as an MCP server named "web" (see
// src/integrations/web-search.ts, Phase 2). The app no longer spawns it beside the master key: the definition is a
// runner builtin (runner:true, internet:true) with the "pi-web-access" sentinel command the runner
// resolves to its installed package. These tests check that definition shape and the manager's reserved-
// name rules; the tools themselves are covered in tests/runner-mcp.test.ts (runner side, inside bwrap).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { McpManager } from "../src/integrations/mcp.ts";
import { webSearchServer, WEB_SEARCH_SERVER } from "../src/integrations/web-search.ts";

test("the web built-in is a runner builtin: sentinel command, internet, sandbox home, no inherited secrets", () => {
	const b = webSearchServer();
	assert.equal(b.name, WEB_SEARCH_SERVER);
	assert.equal(b.runner, true);
	assert.equal(b.internet, true);
	assert.equal(b.command, "pi-web-access");
	assert.deepEqual(b.args, []);
	assert.deepEqual(Object.keys(b.env).sort(), ["HOME", "PATH", "PI_CODING_AGENT_DIR", "PI_WEB_ACCESS_CACHE_ROOT"]);
	assert.equal(b.env.HOME, "/tmp/web-access-home");
	assert.equal(b.env.PI_CODING_AGENT_DIR, "/tmp/web-access-home");
	assert.equal(b.env.PI_WEB_ACCESS_CACHE_ROOT, "/tmp/web-access-home/cache");
	assert.ok(!JSON.stringify(b.env).includes("ANTHROPIC"));
	assert.ok(!JSON.stringify(b.env).includes("OPENAI"));
});

test("mcp.json cannot add, replace or remove the built-in name", async () => {
	const dir = mkdtempSync(join(tmpdir(), "web-search-reserved-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: { web: { url: "http://127.0.0.1:9/mcp" } } }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, "http://127.0.0.1:9", "t".repeat(48), [webSearchServer()]);
	try {
		const errors = await mcp.start();
		assert.ok(errors.some((e) => e.includes('"web" is a built-in server name')), errors.join(" | "));
		// A runner builtin reports kind "stdio" (calls route to the runner), never a locally spawned
		// "builtin" child. With no runner reachable it lands in error state, but stays reserved.
		assert.equal(mcp.list().find((s) => s.name === "web")?.kind, "stdio");
		assert.match((await mcp.add("web", { url: "http://127.0.0.1:9/mcp" })) ?? "", /built-in/);
		assert.match((await mcp.remove("web")) ?? "", /cannot be removed/);
		assert.equal(mcp.list().find((s) => s.name === "web")?.kind, "stdio");
		assert.match(readFileSync(path, "utf8"), /"web"/, "mcp.json entry is left alone");
	} finally {
		await mcp.stopAll();
	}
});
