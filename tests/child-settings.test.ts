// CHILD-SETTINGS: re-applying settings to a subagent chat must leave its spawn-time role alone.
// applySettings with child:true re-applies only the extension selection (+ cwd); top-level chats
// still get the full configure payload. Server wiring (applyChat subagent detection) is pinned by
// source assertions, matching the confine-app/chat-model pattern for server.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { Conversation } from "@earendil-works/pi-durable";
import { applySettings, modelInfo } from "../src/agent/harness.ts";
import { defaultSettings } from "../src/chats/settings.ts";
import * as delegateTool from "../src/extensions/delegate/tool.ts";

const selectionForChildFn = (delegateTool as unknown as { selectionForChild?: (s: unknown) => unknown }).selectionForChild;
function fromChild(sel: unknown): unknown {
	assert.equal(typeof selectionForChildFn, "function", "selectionForChild is exported from delegate/tool.ts");
	return selectionForChildFn!(sel);
}

function makeModels() {
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	models.setProvider(anthropicProvider());
	const info = modelInfo(models, "claude-haiku-5-5");
	assert.ok(info, "claude-haiku-5-5 is in the anthropic catalogue");
	const s = defaultSettings(info, info.id);
	return { models, info, s };
}

function fakeConv(id = 42) {
	const captured: Record<string, unknown>[] = [];
	const conversation = {
		id,
		configure: async (cfg: Record<string, unknown>) => {
			captured.push(cfg);
		},
	} as unknown as Conversation;
	return { conversation, captured };
}

function extNames(list: unknown): string[] {
	return Array.isArray(list) ? list.map((e) => (typeof e === "string" ? e : String((e as { name?: unknown } | null)?.name ?? e))) : [];
}

function normSel(sel: unknown): { add: string[]; remove: string[] } {
	if (!sel || typeof sel !== "object" || Array.isArray(sel)) return { add: [], remove: [...extNames(sel)].sort() };
	const o = sel as { add?: unknown; remove?: unknown };
	return { add: [...extNames(o.add)].sort(), remove: [...extNames(o.remove)].sort() };
}

test("child: re-apply touches only extensions + cwd, never instructions/model/maxTurns/contextLimits", async () => {
	const { models, s } = makeModels();
	const changed = { ...s, maxTurns: 999, thinkingLevel: "high" as const, contextLimit: 123456 };
	const limits = new Map<number, number>();
	const { conversation, captured } = fakeConv();
	await applySettings(conversation, models, changed, {
		child: true,
		cwd: "/work/renamed",
		instructions: "AGENTS.md rules plus the standard text",
		location: "somewhere",
		disabledMcp: ["search"],
		delegates: true,
		billionContext: true,
		keepGoing: true,
		browser: true,
		thinkingLevel: "high",
		contextLimits: limits,
		codemodeFunnel: [],
	});
	assert.equal(captured.length, 1, "exactly one configure call");
	const cfg = captured[0];
	assert.deepEqual(Object.keys(cfg).sort(), ["cwd", "extensions"], "child re-apply sends only cwd + extensions");
	assert.equal(cfg.cwd, "/work/renamed", "folder rename reaches the child through cwd");
	assert.equal(limits.size, 0, "contextLimits untouched for a child");
	const ext = cfg.extensions as { add?: unknown; remove?: unknown };
	assert.deepEqual(extNames(ext.add), ["delegate-budget"], "budget reminders re-added for the child");
	const remove = extNames(ext.remove);
	assert.ok(remove.includes("mcp:search"), "disabled MCP server removed: " + remove.join(","));
	assert.ok(remove.includes("delegate"), "delegate stays removed (no subagent inception): " + remove.join(","));
	assert.ok(remove.includes("keep-going"), "keep-going stays removed: " + remove.join(","));
	assert.ok(!remove.includes("delegate-budget"), "delegate-budget is not in remove");
});

test("child: unknown changed model does not throw and keeps the spawn model", async () => {
	const { models, s } = makeModels();
	const bad = { ...s, modelId: "deleted-model-xyz" };
	const { conversation, captured } = fakeConv();
	await applySettings(conversation, models, bad, { child: true, cwd: "/work" });
	assert.equal(captured.length, 1);
	assert.deepEqual(Object.keys(captured[0]).sort(), ["cwd", "extensions"]);
});

test("child: selection matches the spawn selection; switching an MCP server off adds only it", async () => {
	const { models, s } = makeModels();
	const baseOpts = { cwd: "/work", instructions: "parent instructions", browser: true, billionContext: true, delegates: true, codemodeFunnel: [] as never[] };
	const parent = fakeConv();
	await applySettings(parent.conversation, models, s, { ...baseOpts });
	const parentSel = parent.captured[0].extensions as { remove?: unknown };
	assert.ok(parentSel && Array.isArray(parentSel.remove), "parent top-level selection captured");
	const spawnSel = fromChild({ remove: extNames(parentSel.remove) });
	const child = fakeConv();
	await applySettings(child.conversation, models, { ...s, maxTurns: 999 }, { ...baseOpts, child: true, instructions: "changed rules text" });
	assert.deepEqual(normSel(child.captured[0].extensions), normSel(spawnSel), "child selection equals spawn selection for the same switches");
	const off = fakeConv();
	await applySettings(off.conversation, models, s, { ...baseOpts, child: true, disabledMcp: ["web-search"] });
	const offNorm = normSel(off.captured[0].extensions);
	const spawnNorm = normSel(spawnSel);
	assert.deepEqual(offNorm.remove, [...spawnNorm.remove, "mcp:web-search"].sort(), "MCP off adds exactly that server to removals");
	assert.deepEqual(offNorm.add, ["delegate-budget"]);
	assert.ok(offNorm.remove.includes("delegate") && offNorm.remove.includes("keep-going"), "delegate + keep-going stay removed");
});

test("child: parent with folding off gives the same spawn selection", async () => {
	const { models, s } = makeModels();
	const baseOpts = { cwd: "/work", browser: true, billionContext: false, delegates: true, codemodeFunnel: [] as never[] };
	const parent = fakeConv();
	await applySettings(parent.conversation, models, s, { ...baseOpts });
	const parentSel = parent.captured[0].extensions as { remove?: unknown };
	const spawnSel = fromChild({ remove: extNames(parentSel.remove) });
	const child = fakeConv();
	await applySettings(child.conversation, models, s, { ...baseOpts, child: true });
	assert.deepEqual(normSel(child.captured[0].extensions), normSel(spawnSel));
	assert.ok(normSel(child.captured[0].extensions).remove.some((n) => n.includes("billion")), "billion-context off stub present in removals");
});

test("top-level: without child, configure still sends the full payload", async () => {
	const { models, s } = makeModels();
	const changed = { ...s, maxTurns: 999, contextLimit: 123456 };
	const limits = new Map<number, number>();
	const { conversation, captured } = fakeConv();
	await applySettings(conversation, models, changed, { instructions: "FOLDER RULES", cwd: "/work", contextLimits: limits });
	assert.equal(captured.length, 1);
	const cfg = captured[0];
	for (const key of ["model", "instructions", "maxTurns", "thinkingLevel", "compaction", "extensions"]) assert.ok(key in cfg, "top-level configure includes " + key);
	assert.equal(cfg.maxTurns, 999);
	assert.ok(String(cfg.instructions).includes("FOLDER RULES"));
	assert.equal(limits.get(42), 123456, "contextLimits still recorded for top-level chats");
});

test("selectionForChild: strips delegate-budget from remove and re-adds it; array form preserved", () => {
	const obj = fromChild({ remove: ["delegate-budget", "mcp:x"] }) as { add?: unknown; remove?: unknown };
	assert.deepEqual(extNames(obj.add), ["delegate-budget"]);
	assert.deepEqual([...extNames(obj.remove)].sort(), ["delegate", "keep-going", "mcp:x"]);
	const arr = fromChild(["browser", "delegate", "delegate-budget"]);
	assert.deepEqual(extNames(arr), ["browser", "delegate-budget"]);
});

test("child: noTools parent and browser off remove coding-tools, tool-search, codemode and browser", async () => {
	const { models, s } = makeModels();
	const { conversation, captured } = fakeConv();
	await applySettings(conversation, models, s, { child: true, cwd: "/work", noTools: true, browser: false, delegates: true, billionContext: true });
	assert.equal(captured.length, 1);
	const ext = captured[0].extensions as { add?: unknown; remove?: unknown };
	const remove = extNames(ext.remove);
	for (const name of ["coding-tools", "tool-search", "codemode", "browser", "delegate", "keep-going"]) assert.ok(remove.includes(name), name + " removed: " + remove.join(","));
	assert.deepEqual(extNames(ext.add), ["delegate-budget"]);
});

test("child: re-applying twice is idempotent", async () => {
	const { models, s } = makeModels();
	const { conversation, captured } = fakeConv();
	const opts = { child: true, cwd: "/work", browser: true, disabledMcp: ["search"] };
	await applySettings(conversation, models, s, opts);
	await applySettings(conversation, models, { ...s, maxTurns: 999 }, opts);
	assert.equal(captured.length, 2);
	assert.deepEqual(normSel(captured[1].extensions), normSel(captured[0].extensions), "second re-apply yields the same selection");
	assert.deepEqual(normSel(captured[1].extensions).add, ["delegate-budget"]);
});

test("child: without cwd the configure payload is extensions only", async () => {
	const { models, s } = makeModels();
	const { conversation, captured } = fakeConv();
	await applySettings(conversation, models, s, { child: true, browser: true });
	assert.equal(captured.length, 1);
	assert.deepEqual(Object.keys(captured[0]), ["extensions"]);
});

test("server: applyChat detects subagents and passes child with parent switch lookups", () => {
	const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
	const start = server.indexOf("async function applyChat");
	const end = server.indexOf("function reaEnabledFor", start);
	assert.ok(start > 0 && end > start, "applyChat slice found");
	const slice = server.slice(start, end);
	assert.match(slice, /taskOwned/, "taskOwned index check");
	assert.match(slice, /subagentParents\[String\(id\)\]/, "subagentParents check");
	assert.match(slice, /parentInfo\?\.parentId/, "parent id taken from subagentParents entry");
	assert.match(slice, /budgetFor\(String\(id\)\)\?\.parentId/, "budget-record parent fallback for pruned entries");
	assert.match(slice, /isVoiceChat\(switchId\)/, "voice lookup by parent switch id");
	assert.match(slice, /keepGoing\.isOn\(Number\(switchId\)\)/, "keepGoing lookup by parent switch id");
	assert.match(slice, /billionContext\.isOn\(Number\(switchId\)\)/, "billionContext lookup by parent switch id");
	assert.match(slice, /delegates\.isOn\(Number\(switchId\)\)/, "delegates lookup by parent switch id");
	assert.match(slice, /child: isChild/, "child flag passed to applySettings");
	assert.match(slice, /cwd: folderPath\(folder\)/, "cwd still passed (folder rename path)");
});
