// Per-host SSH servers. Checks: each configured host becomes an ssh-<host> server with one tool, hosts that
// leave the list are removed, new hosts appear on refresh, ssh-<host> cannot be removed through mcp.json, a
// long host name is refused, and the per-folder enabledMcp allowlist decides which servers are on. The portal
// is a fake PortalAccess in this process (no network, no SSH).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { McpManager, type PortalAccess } from "../src/integrations/mcp.ts";
import { mcpDisabledFor } from "../src/folders/workspace-config.ts";

let dir = "";
const calls: { host: string; command: string }[] = [];
const toolNames = (r: ReturnType<typeof createRegistry>) => r.snapshot().tools().map((x) => x.tool.name);

before(() => {
	dir = mkdtempSync(join(tmpdir(), "ssh-hosts-"));
});

function setup(hosts: () => Promise<string[]>) {
	const path = join(dir, `mcp-${Math.random().toString(36).slice(2)}.json`);
	writeFileSync(path, JSON.stringify({ mcpServers: {} }));
	const registry = createRegistry();
	const portal: PortalAccess = {
		listHostNames: hosts,
		runExec: async (host, command) => {
			calls.push({ host, command });
			return { stdout: "ok\n", stderr: "", exitCode: 0, timedOut: false, truncated: false };
		},
	};
	const mcp = new McpManager(registry, path, "http://127.0.0.1:9", "t".repeat(48), [], portal);
	let changes = 0;
	mcp.onChange = () => changes++;
	return { registry, mcp, changes: () => changes };
}

test("each configured host becomes an ssh-<host> server, and only the host list decides which exist", async () => {
	let hosts = ["lab", "db"];
	const { registry, mcp } = setup(async () => hosts);
	await mcp.start();
	try {
		const names = mcp.list().map((s) => s.name).sort();
		assert.deepEqual(names, ["ssh-db", "ssh-lab"]);
		assert.deepEqual(toolNames(registry).filter((n) => n.startsWith("mcp__ssh-")).sort(), ["mcp__ssh-db__remote_exec", "mcp__ssh-lab__remote_exec"]);

		// A host leaves the configured list: its server goes, the other stays.
		hosts = ["db"];
		await mcp.refreshHosts();
		assert.deepEqual(mcp.list().map((s) => s.name).sort(), ["ssh-db"]);
		assert.deepEqual(toolNames(registry).filter((n) => n.startsWith("mcp__ssh-")), ["mcp__ssh-db__remote_exec"]);

		// A new host appears on refresh.
		hosts = ["db", "web"];
		await mcp.refreshHosts();
		assert.ok(mcp.list().some((s) => s.name === "ssh-web" && s.state === "ready"));
	} finally {
		await mcp.stopAll();
	}
});

test("a host's server runs commands on that host only, and the model cannot choose another", async () => {
	const { registry, mcp } = setup(async () => ["lab"]);
	await mcp.start();
	try {
		const tool = registry.snapshot().tools().find((x) => x.tool.name === "mcp__ssh-lab__remote_exec")!.tool as any;
		assert.deepEqual(Object.keys(tool.parameters.properties), ["command"]);
		assert.deepEqual(tool.parameters.required, ["command"]);
		const before = calls.length;
		await tool.execute({ command: "uptime", host: "db" }, {} as any);
		assert.equal(calls.length, before + 1);
		assert.equal(calls.at(-1)!.host, "lab", "the host argument is fixed to the server's host");
	} finally {
		await mcp.stopAll();
	}
});

test("ssh-<host> names cannot be removed through mcp.json, and the host list is the only way to drop them", async () => {
	const { mcp } = setup(async () => ["lab"]);
	await mcp.start();
	try {
		const message = await mcp.remove("ssh-lab");
		assert.match(message ?? "", /follows the portal's host list/);
		assert.ok(mcp.list().some((s) => s.name === "ssh-lab"));
		assert.match((await mcp.add("ssh-lab", {})) ?? "", /built-in server name/);
	} finally {
		await mcp.stopAll();
	}
});

test("a host name too long for a model tool name is an error, not a broken tool", async () => {
	const longHost = "h".repeat(43);
	const { registry, mcp } = setup(async () => [longHost]);
	await mcp.start();
	try {
		const status = mcp.list().find((s) => s.name === `ssh-${longHost}`)!;
		assert.equal(status.state, "error");
		assert.match(status.error ?? "", /too long for a model tool name \(max 42 characters\)/);
		assert.equal(toolNames(registry).some((n) => n.includes(longHost)), false);
	} finally {
		await mcp.stopAll();
	}
});

test("while the host list cannot be read, the current ssh servers stay", async () => {
	let fail = false;
	const { mcp } = setup(async () => { if (fail) throw new Error("hosts.json unreadable"); return ["lab"]; });
	await mcp.start();
	try {
		fail = true;
		await mcp.refreshHosts();
		assert.ok(mcp.list().some((s) => s.name === "ssh-lab"));
	} finally {
		await mcp.stopAll();
	}
});

test("enabledMcp is an allowlist: every server not listed is off; without it the legacy disabledMcp list applies", () => {
	const names = ["ssh-lab", "docs"];
	assert.deepEqual(mcpDisabledFor({ enabledMcp: [] }, names), names);
	assert.deepEqual(mcpDisabledFor({ enabledMcp: ["ssh-lab"] }, names), ["docs"]);
	assert.deepEqual(mcpDisabledFor({ disabledMcp: ["docs"] }, names), ["docs"]);
	assert.deepEqual(mcpDisabledFor({ enabledMcp: ["docs"], disabledMcp: ["docs"] }, names), ["ssh-lab"], "enabledMcp wins over disabledMcp");
	assert.deepEqual(mcpDisabledFor(undefined, names), []);
});
