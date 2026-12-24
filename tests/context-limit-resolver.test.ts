import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";
import { contextLimitGetter } from "../src/agent/harness.ts";

const root = join(import.meta.dirname, "..");

function src(rel: string): string {
	return readFileSync(join(root, rel), "utf8");
}

test("BC-LIMIT getter: resolver wins, map is only the fallback", () => {
	const map = new Map<number, number>([[7, 111]]);
	assert.equal(contextLimitGetter(() => 222, map)(7), 222, "a resolver answer beats a stale map entry");
	assert.equal(contextLimitGetter(undefined, map)(7), 111, "no resolver falls back to the map");
	assert.equal(contextLimitGetter(() => undefined, map)(7), 111, "a resolver miss (settings failure) falls back to the map; delegate children never write a map entry (applyChat isChild includes the budgetFor clause)");
	assert.equal(contextLimitGetter(undefined, new Map())(9), undefined, "neither source knows the chat: no limit");
});

async function firstRequestSeen(contextLimit: (id: number) => number | undefined): Promise<string> {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-limit-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(billionContextExtension({ contextLimit }));
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const model = faux.getModel();
	const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	const seen: string[] = [];
	faux.setResponses([
		(ctx: { messages: unknown[] }) => {
			seen.push(JSON.stringify(ctx.messages));
			return fauxAssistantMessage("ok");
		},
	]);
	const s = await conv.submit({ type: "input", content: "PADDING ".repeat(200) }, BACKGROUND_CONTEXT);
	await s.wait(BACKGROUND_CONTEXT);
	return seen[0] ?? "";
}

test("BC-LIMIT behavioral: a resolver-provided limit fires the nudge with an empty map; no limit stays silent", async () => {
	const withResolver = await firstRequestSeen(contextLimitGetter(() => 200, new Map()));
	assert.match(withResolver, /\[billion-context\] The context looks nearly full/, "reopened chats get nudges without ever entering the map");
	const without = await firstRequestSeen(contextLimitGetter(undefined, new Map()));
	assert.equal(without.includes("[billion-context]"), false, "no resolver and no map entry: silent, as before");
});

test("BC-LIMIT wires: pre-harness holder, pre-only openHarness arg, assignment before applyChat/resume, openChat seed", () => {
	const harnessSrc = src("src/agent/harness.ts");
	assert.match(harnessSrc, /contextLimitOf\?: \(conversationId: number\) => number \| undefined;/, "OpenHarnessOptions carries the synchronous resolver");
	assert.ok(harnessSrc.includes("contextLimit: contextLimitGetter(options.contextLimitOf, contextLimits)"), "the extension getter composes resolver over map");
	const boot = src("src/bootstrap.ts");
	assert.match(boot, /contextLimitResolver: \{ fn\?: \(conversationId: number\) => number \| undefined \};/, "PreHarnessState declares the holder");
	const preStart = boot.indexOf("export async function bootstrapPreHarness");
	const preEnd = boot.indexOf("export interface PostHarnessState");
	const preBody = boot.slice(preStart, preEnd);
	assert.ok(preBody.includes("const contextLimitResolver"), "the holder is created pre-harness (BUG-19 pattern)");
	assert.ok(preBody.includes("contextLimitResolver,"), "the holder rides the PreHarnessState return");
	const server = src("src/server.ts");
	const openAt = server.indexOf("await openHarness(");
	const argsEnd = server.indexOf("harnessSettings: pre.harnessSettings", openAt);
	const args = server.slice(openAt, argsEnd);
	assert.ok(args.includes("contextLimitOf: (id) => pre.contextLimitResolver.fn?.(id)"), "openHarness receives only the pre holder closure");
	assert.ok(!args.includes("ctx.") && !args.includes("post.") && !args.includes("opened."), "the openHarness args still capture pre only (TDZ rule)");
	const assignAt = server.indexOf("pre.contextLimitResolver.fn =");
	assert.ok(assignAt > 0, "server assigns the real resolver after ctx assembly");
	assert.ok(assignAt < server.indexOf("await applyChat(root, root.id)"), "assignment lands before the startup applyChat");
	const applyAt = server.indexOf("await applyChat(root, root.id)");
		assert.ok(assignAt < server.indexOf("harness.resume();", applyAt), "assignment lands before resume");
	const slice = server.slice(assignAt, assignAt + 700);
	assert.match(slice, /taskOwned/, "delegate children are excluded from the live resolver");
	assert.ok(slice.includes("subagentParents[String(id)]"), "the subagent-parent predicate is reused");
	assert.ok(slice.includes("budgetFor(String(id))"), "the delegate-budget predicate is reused");
	assert.ok(slice.includes("settingsFor(id)"), "the resolver answers from the live settings resolution");
	assert.ok(slice.indexOf("try {") > -1 && slice.indexOf("try {") < slice.indexOf("budgetFor(String(id))"), "the child predicate sits inside the try: a throwing budget lookup answers undefined, never breaks the request");
	const isChildAt = server.indexOf("const isChild =");
	const isChildLine = server.slice(isChildAt, isChildAt + 300);
	assert.ok(isChildLine.includes("delegates.budgetFor(String(id))?.parentId !== undefined"), "applyChat classifies budget-only children as children, so no map entry is ever written for them");
	const watchAt = server.indexOf("watchConversations.set(joined, conv)");
	const seedAt = server.indexOf("liveConversations.set(Number(conv.id), conv)");
	assert.ok(seedAt > watchAt && seedAt - watchAt < 200, "openChat seeds liveConversations beside the watch registration");
});
