// Android (adb-mcp) built-in: a runner stdio server named "android" with a 14-tool Gradle build/test allowlist (see src/integrations/android.ts).
// The allowlist must only hold names the real MCP server advertises: adb-mcp v0.25.0 advertises 81 tools (verified
// by a tools/list spike, 2026-12-09); device/emulator/ADB tools are excluded because v1 is build-only.
// No real adb-mcp needed: a fake runner answers /v1/mcp/start with allowed + disallowed tools, and the manager
// must filter to the allowlist, install only mcp__android__* names that fit the 64-char tool name limit, and pass
// internet:true (Gradle dependency downloads) plus the 10-minute timeout in the start body.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { McpManager } from "../src/integrations/mcp.ts";
import { androidServer, ANDROID_SERVER, ANDROID_MCP_VERSION, ADB_MCP_BIN, ANDROID_HOME, ANDROID_TIMEOUT_MS, ANDROID_ALLOWED_TOOLS, ANDROID_INSTRUCTIONS } from "../src/integrations/android.ts";

const toolNames = (r: ReturnType<typeof createRegistry>) => r.snapshot().tools().map((x) => x.tool.name);
let server: Server;
let runnerUrl = "";
const seenStarts: any[] = [];

before(async () => {
	server = createServer((req, res) => {
		let body = "";
		req.on("data", (c) => (body += c));
		req.on("end", () => {
			const msg = JSON.parse(body || "{}");
			res.writeHead(200, { "content-type": "application/json" });
			if (req.url?.endsWith("/v1/mcp/start")) {
				seenStarts.push(msg);
				const tools = [
					...[...ANDROID_ALLOWED_TOOLS].map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })),
					{ name: "adb_shell", description: "must be filtered (device tool)", inputSchema: { type: "object", properties: {} } },
					{ name: "emulator_create", description: "must be filtered (emulator tool)", inputSchema: { type: "object", properties: {} } },
				];
				res.end(JSON.stringify({ ok: true, tools }));
				return;
			}
			if (req.url?.endsWith("/v1/mcp/call")) {
				res.end(JSON.stringify({ ok: true, content: [{ type: "text", text: "BUILD SUCCESSFUL" }], isError: false }));
				return;
			}
			res.end(JSON.stringify({ ok: true }));
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	runnerUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => server?.close());

test("androidServer is a pinned runner stdio server with a long timeout, internet and minimal env", () => {
	const b = androidServer();
	assert.equal(b.name, ANDROID_SERVER);
	assert.equal(b.runner, true);
	assert.equal(b.internet, true, "Gradle downloads dependencies at build time");
	assert.equal(b.timeoutMs, ANDROID_TIMEOUT_MS);
	assert.ok(ANDROID_TIMEOUT_MS >= 600_000);
	assert.equal(b.command, ADB_MCP_BIN);
	assert.equal(ADB_MCP_BIN, "/usr/local/bin/adb-mcp");
	assert.deepEqual(b.args, []);
	assert.ok(b.description.includes(ANDROID_MCP_VERSION));
	assert.equal(b.env.HOME, "/tmp/android-home");
	assert.equal(b.env.GRADLE_USER_HOME, "/tmp/android-home/.gradle");
	assert.equal(b.env.ANDROID_HOME, ANDROID_HOME);
	assert.equal(b.env.ANDROID_SDK_ROOT, ANDROID_HOME);
	assert.equal(ANDROID_HOME, "/usr/lib/android-sdk");
	assert.ok(!JSON.stringify(b.env).includes("ANTHROPIC"));
	assert.equal(ANDROID_ALLOWED_TOOLS.size, 14);
	for (const t of ["gradle_build", "build_status", "cancel_build", "run_unit_tests", "list_gradle_tasks", "list_gradle_variants", "list_gradle_projects", "gradle_project_properties", "get_coverage_report", "get_file_coverage", "session_set_defaults", "session_show_defaults", "session_clear_defaults", "doctor"]) {
		assert.ok(ANDROID_ALLOWED_TOOLS.has(t), t);
	}
	assert.ok(!ANDROID_ALLOWED_TOOLS.has("adb_shell"));
	assert.ok(!ANDROID_ALLOWED_TOOLS.has("emulator_create"));
	for (const t of ANDROID_ALLOWED_TOOLS) assert.ok(`mcp__android__${t}`.length <= 64, t);
});

test("manager installs only allowed Android tools through the fake runner and passes internet + timeout", async () => {
	const dir = mkdtempSync(join(tmpdir(), "android-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: {} }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, runnerUrl, "t".repeat(48), [androidServer()]);
	try {
		const errors = await mcp.start();
		assert.deepEqual(errors, []);
		const status = mcp.list().find((s) => s.name === ANDROID_SERVER);
		assert.equal(status?.state, "ready", status?.error);
		assert.equal(status?.kind, "stdio");
		assert.equal(status?.toolCount, ANDROID_ALLOWED_TOOLS.size);
		const names = toolNames(registry);
		assert.ok(names.includes("mcp__android__gradle_build"));
		assert.ok(names.includes("mcp__android__run_unit_tests"));
		assert.ok(!names.some((n) => n.includes("adb_shell")));
		assert.ok(!names.some((n) => n.includes("emulator_create")));
		assert.equal(seenStarts.at(-1)?.timeoutMs, ANDROID_TIMEOUT_MS);
		assert.equal(seenStarts.at(-1)?.internet, true);
		assert.equal(seenStarts.at(-1)?.command, ADB_MCP_BIN);
		assert.equal(seenStarts.at(-1)?.env.ANDROID_HOME, ANDROID_HOME);
	} finally {
		await mcp.stopAll();
	}
});

test("Android instructions state the build-only boundary and polling flow", () => {
	assert.match(ANDROID_INSTRUCTIONS, /build-only/);
	assert.match(ANDROID_INSTRUCTIONS, /gradle_build/);
	assert.match(ANDROID_INSTRUCTIONS, /build_status/);
	assert.match(ANDROID_INSTRUCTIONS, /device\/emulator tools are not enabled/);
	assert.match(ANDROID_INSTRUCTIONS, /Gradle downloads dependencies/);
});
