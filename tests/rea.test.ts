// REA (rea-agents) built-in: a runner stdio server named "rea" with a 14-tool JS allowlist (see src/integrations/rea.ts).
// The allowlist must only hold names the real MCP server advertises: `analyze` and `capabilities` are
// CLI-only (a live tools/list does not include them), so they were dropped 2026-12-08.
// No real REA needed: a fake runner answers /v1/mcp/start with allowed + disallowed tools, and the manager
// must filter to the allowlist and install only mcp__rea__* names that fit the 64-char tool name limit.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { McpManager } from "../src/integrations/mcp.ts";
import { reaServer, REA_SERVER, REA_VERSION, REA_SCRIPT, REA_TIMEOUT_MS, REA_ALLOWED_TOOLS, REA_INSTRUCTIONS } from "../src/integrations/rea.ts";
import { extractEvidenceId } from "../public/views/tool-view.js";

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
					...[...REA_ALLOWED_TOOLS].map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} } })),
					{ name: "capture_runtime", description: "must be filtered", inputSchema: { type: "object", properties: {} } },
					{ name: "analyze_web_bundle", description: "must be filtered", inputSchema: { type: "object", properties: {} } },
				];
				res.end(JSON.stringify({ ok: true, tools }));
				return;
			}
			if (req.url?.endsWith("/v1/mcp/call")) {
				res.end(JSON.stringify({ ok: true, content: [{ type: "text", text: '{"evidence_id":"rea_abc123","summary":"ok"}' }], isError: false }));
				return;
			}
			res.end(JSON.stringify({ ok: true }));
		});
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
	runnerUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => server?.close());

test("reaServer is a pinned runner stdio server with a long timeout and minimal env", () => {
	const b = reaServer();
	assert.equal(b.name, REA_SERVER);
	assert.equal(b.runner, true);
	assert.equal(b.timeoutMs, REA_TIMEOUT_MS);
	assert.ok(REA_TIMEOUT_MS >= 600_000);
	assert.equal(b.args?.[0], REA_SCRIPT);
	assert.ok(REA_SCRIPT.includes("rea-agents"));
	assert.ok(b.description.includes(REA_VERSION));
	assert.equal(b.env.HOME, "/tmp/rea-home");
	assert.ok(!JSON.stringify(b.env).includes("ANTHROPIC"));
	assert.equal(REA_ALLOWED_TOOLS.size, 14);
	assert.ok(!REA_ALLOWED_TOOLS.has("analyze"));
	assert.ok(!REA_ALLOWED_TOOLS.has("capabilities"));
	assert.ok(REA_ALLOWED_TOOLS.has("analyze_javascript_application"));
	assert.ok(REA_ALLOWED_TOOLS.has("inspect_analysis_view"));
	assert.ok(!REA_ALLOWED_TOOLS.has("capture_runtime"));
	for (const t of REA_ALLOWED_TOOLS) assert.ok(`mcp__rea__${t}`.length <= 64, t);
});

test("manager installs only allowed REA tools through the fake runner and passes timeout", async () => {
	const dir = mkdtempSync(join(tmpdir(), "rea-"));
	const path = join(dir, "mcp.json");
	writeFileSync(path, JSON.stringify({ mcpServers: {} }));
	const registry = createRegistry();
	const mcp = new McpManager(registry, path, runnerUrl, "t".repeat(48), [reaServer()]);
	try {
		const errors = await mcp.start();
		assert.deepEqual(errors, []);
		const status = mcp.list().find((s) => s.name === REA_SERVER);
		assert.equal(status?.state, "ready", status?.error);
		assert.equal(status?.kind, "stdio");
		assert.equal(status?.toolCount, REA_ALLOWED_TOOLS.size);
		const names = toolNames(registry);
		assert.ok(names.includes("mcp__rea__analyze_javascript_application"));
		assert.ok(names.includes("mcp__rea__inspect_analysis_view"));
		assert.ok(!names.some((n) => n.includes("capture_runtime")));
		assert.ok(!names.some((n) => n.includes("analyze_web_bundle")));
		assert.equal(seenStarts.at(-1)?.timeoutMs, REA_TIMEOUT_MS);
		assert.equal(seenStarts.at(-1)?.command, "node");
	} finally {
		await mcp.stopAll();
	}
});

test("REA instructions tell the model to page Evidence and cite evidence_id", () => {
	assert.match(REA_INSTRUCTIONS, /inspect_analysis_view/);
	assert.match(REA_INSTRUCTIONS, /evidence_id/);
	assert.match(REA_INSTRUCTIONS, /never ask for complete output/i);
	assert.match(REA_INSTRUCTIONS, /runner restart loses/i);
});

test("extractEvidenceId finds REA evidence ids in JSON and plain text", () => {
	assert.equal(extractEvidenceId('{"evidence_id":"rea_abc123","x":1}'), "rea_abc123");
	assert.equal(extractEvidenceId("evidence_id: rea_xyz-1\nmore"), "rea_xyz-1");
	assert.equal(extractEvidenceId('"evidence_id": "E9"'), "E9");
	assert.equal(extractEvidenceId("no id here"), null);
	assert.equal(extractEvidenceId(undefined), null);
	assert.equal(extractEvidenceId(""), null);
});
