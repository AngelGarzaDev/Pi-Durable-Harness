// billion-context delegates port D5/D6: the `delegate` tool through a real Harness with the faux
// provider — foreground child answer, permission inheritance (child copies the parent agent
// minus the delegate extension), answer cap, unknown-role error, deadline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { obj } from "@earendil-works/pi-schema";
import { delegateExtension } from "../src/delegate/extension.ts";
import { DELEGATE_ROLE_SPECS, delegateRoleFromInstructions } from "../src/delegate/roles.ts";
import { runningSubagents } from "../src/working.ts";
import { DELEGATE_MAX_ANSWER_CHARS, DELEGATE_TOOL_NAME, createDelegateTool } from "../src/delegate/tool.ts";

// A stand-in for a parent-enabled extension (browser/github/MCP/...): the child must inherit it.
const extraExtension = defineExtension({
	name: "extra-tools",
	tools: [
		defineTool({
			name: "extra_tool",
			description: "A tool only the parent chat enabled.",
			parameters: obj({}),
			replay: "safe",
			async execute() {
				return { output: [{ type: "text" as const, text: "extra" }] };
			},
		}),
	],
});

async function setup(opts: { timeoutMs?: number; onChildCreated?: (childId: string, parentId: string) => void; extraTools?: boolean } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pdw-delegate-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(createCodingTools());
	registry.install(delegateExtension({ timeoutMs: opts.timeoutMs, onChildCreated: opts.onChildCreated }));
	if (opts.extraTools) registry.install(extraExtension);
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const model = faux.getModel();
	const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	const seenCtx: string[] = [];
	const record = (answer: ReturnType<typeof fauxAssistantMessage>) => (ctx: unknown) => {
		seenCtx.push(JSON.stringify(ctx));
		return answer;
	};
	const tool = (name: string, args: Record<string, unknown>, id: string) =>
		record(fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" }));
	const say = (text: string) => record(fauxAssistantMessage(text));
	const send = async (content: string) => {
		const s = await conv.submit({ type: "input", content }, BACKGROUND_CONTEXT);
		await s.wait(BACKGROUND_CONTEXT);
	};
	const transcriptOnce = async () => {
		const watch = await conv.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		await new Promise((r) => setTimeout(r, 100));
		const out = JSON.stringify(watch.value.entries);
		watch.stop?.();
		return out;
	};
	// A parked delegate wakes asynchronously; poll until the parent's next answer lands (5s budget).
	const transcript = async (until?: string) => {
		let out = await transcriptOnce();
		if (until) for (let i = 0; i < 50 && !out.includes(until); i++) { await new Promise((r) => setTimeout(r, 100)); out = await transcriptOnce(); }
		return out;
	};
	const delegate = (agent: string, task: string, id: string) => tool(DELEGATE_TOOL_NAME, { agent, task }, id);
	return { faux, harness, conv, seenCtx, record, tool, say, send, transcript, delegate };
}

test("delegate: child answer returns to the parent; child inherits write/edit tools but not delegate", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.delegate("researcher", "investigate the secret word", "t1"),
		h.say("CHILD-ANSWER-TEXT"),
		h.say("PARENT-DONE"),
	]);
	await h.send("delegate please");
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("PARENT-DONE"), "parent finished; tail: " + t.slice(-1500));
	assert.ok(t.includes("CHILD-ANSWER-TEXT"), "child answer is the tool result");
	assert.ok(t.includes('"conversationId"'), "structured output carries the child conversation id");
	assert.match(t, /"details":\{[^}]*"agent":"researcher"[^}]*"status":"done"/, "the result message details (the UI channel) carry role and status for the subagent badge");
	const childCtx = h.seenCtx[1] ?? "";
	assert.ok(childCtx.includes('"read"'), "child request offers the read tool");
	assert.ok(childCtx.includes('"write"'), "child inherits the parent's write tool");
	assert.ok(childCtx.includes('"edit"'), "child inherits the parent's edit tool");
	assert.equal(childCtx.includes('"delegate"'), false, "child request does not offer delegate (no subagent inception)");
});

test("delegate: child inherits the parent's extension tools, and ones the parent removed stay removed", async () => {
	const h = await setup({ extraTools: true });
	h.faux.setResponses([
		h.delegate("researcher", "use your tools", "t1"),
		h.say("CHILD-ANSWER-TEXT"),
		h.say("PARENT-DONE"),
	]);
	await h.send("delegate please");
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("PARENT-DONE"), "parent finished; tail: " + t.slice(-1500));
	assert.ok((h.seenCtx[1] ?? "").includes('"extra_tool"'), "child inherits the extension tool the parent has");
	assert.equal((h.seenCtx[1] ?? "").includes('"delegate"'), false, "child still cannot delegate");

	// A parent with the extension switched off: its child must not gain it back (inherit, not superset).
	const h2 = await setup({ extraTools: true });
	await h2.conv.configure({ extensions: { remove: [defineExtension({ name: "extra-tools", tools: [] })] } }, BACKGROUND_CONTEXT);
	h2.faux.setResponses([
		h2.delegate("researcher", "investigate", "t1"),
		h2.say("CHILD-ANSWER-TEXT"),
		h2.say("PARENT-DONE"),
	]);
	await h2.send("delegate please");
	const t2 = await h2.transcript("PARENT-DONE");
	assert.ok(t2.includes("PARENT-DONE"), "parent finished; tail: " + t2.slice(-1500));
	assert.equal((h2.seenCtx[1] ?? "").includes('"extra_tool"'), false, "child does not gain a tool the parent removed");
	assert.ok((h2.seenCtx[1] ?? "").includes('"write"'), "child still inherits the parent's other tools");
});

test("delegate: role prompts say permissions are inherited except subagent creation", () => {
	for (const spec of Object.values(DELEGATE_ROLE_SPECS)) {
		assert.ok(spec.prompt.includes("same tools and permissions as the parent chat"), `${spec.role} prompt states inheritance`);
		assert.ok(spec.prompt.includes("cannot create subagents"), `${spec.role} prompt states the one exception`);
		assert.equal(spec.prompt.includes("cannot edit"), false, `${spec.role} prompt does not claim read-only`);
	}
});

test("delegate: answers over the cap are truncated with a pointer to the child chat", async () => {
	const h = await setup();
	const big = "x".repeat(DELEGATE_MAX_ANSWER_CHARS + 1000);
	h.faux.setResponses([h.delegate("oracle", "long answer please", "t1"), h.say(big), h.say("PARENT-DONE")]);
	await h.send("delegate please");
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("truncated 1000 chars"), "tool result reports the truncation");
	assert.equal(t.includes(big), false, "the full oversized answer is not copied into the parent");
});

	test("delegate: an unknown role (an unlisted name) is an error result, not a crash", async () => {
	const h = await setup();
	h.faux.setResponses([h.delegate("worker", "edit something", "t1"), h.say("PARENT-AFTER-ERROR")]);
	await h.send("delegate please");
	const t = await h.transcript("PARENT-AFTER-ERROR");
	assert.ok(t.includes("PARENT-AFTER-ERROR"), "parent continued after the error result");
	assert.ok(t.includes("Unknown delegate role"), "error names the valid roles");
});

test("delegate: a child that never answers is aborted at the deadline", async () => {
	const h = await setup({ timeoutMs: 80 });
	// A child that answers only long after the 80ms deadline. (A never-settling faux promise would
	// park the harness loop itself, which is a faux-only pathology: real transports settle or abort.)
	const hang = async (_ctx: unknown) => {
		await new Promise((r) => setTimeout(r, 400));
		return fauxAssistantMessage("LATE-CHILD-ANSWER");
	};
	h.faux.setResponses([h.delegate("researcher", "hang forever", "t1"), hang, h.say("PARENT-AFTER-TIMEOUT")]);
	// The parent submission stays open while its tool is parked and the child run never settles;
	// the deadline wake is what ends the tool call, so do not block on send() here.
	await Promise.race([h.send("delegate please"), new Promise((r) => setTimeout(r, 3000))]);
	const t = await h.transcript("PARENT-AFTER-TIMEOUT");
	assert.ok(t.includes("PARENT-AFTER-TIMEOUT"), "parent continued after the timeout error result");
	assert.ok(t.includes("timed out"), "timeout is reported to the parent");
});

test("delegate: delegateRoleFromInstructions names each role's child and nothing else", () => {
	for (const spec of Object.values(DELEGATE_ROLE_SPECS)) {
		assert.equal(delegateRoleFromInstructions(spec.prompt), spec.role, `${spec.role} prompt resolves to itself`);
		assert.equal(delegateRoleFromInstructions(`rules before\n${spec.prompt}\nrules after`), spec.role, `${spec.role} resolves with surrounding instructions`);
	}
	assert.equal(delegateRoleFromInstructions("an ordinary chat's instructions"), null);
	assert.equal(delegateRoleFromInstructions(null), null);
	assert.equal(delegateRoleFromInstructions(undefined), null);
});

test("delegate: while parked, the live slot details name role, task and child chat", async () => {
	const h = await setup();
	let release!: () => void;
	const gate = new Promise<void>((r) => { release = r; });
	const child = async () => { await gate; return fauxAssistantMessage("CHILD-ANSWER"); };
	h.faux.setResponses([h.delegate("researcher", "investigate the gated thing", "t1"), child, h.say("PARENT-DONE")]);
	const sending = h.send("delegate please");
	// Poll the parent's live doc until the parked delegate slot shows up with its details.
	let subs: ReturnType<typeof runningSubagents> = [];
	for (let i = 0; i < 60 && subs.length === 0; i++) {
		const watch = await h.conv.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		await new Promise((r) => setTimeout(r, 60));
		subs = runningSubagents(watch.value.docs as Record<string, unknown>);
		watch.stop?.();
	}
	release();
	await sending;
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("PARENT-DONE"), "parent finished after the gated child answered");
	assert.equal(subs.length, 1, "exactly one running subagent was visible while parked");
	assert.equal(subs[0].role, "researcher");
	assert.equal(subs[0].task, "investigate the gated thing");
	assert.match(subs[0].childId ?? "", /^\d+$/, "the child chat id rides in the details");
});

test("delegate: tool description tells the model independent calls can run in parallel in one block", () => {
	const description = String(createDelegateTool().description ?? "");
	assert.match(description, /same block so they run in parallel/);
	assert.match(description, /answers together/);
	assert.match(description, /full extra model run/);
	assert.match(description, /do not depend on each other's results/);
	assert.match(description, /inherits this chat's tools and permissions exactly/);
	assert.match(description, /cannot create subagents of its own/);
	assert.equal(description.includes("read-only"), false, "description no longer calls subagents read-only");
});

test("delegate: two calls in one block run parallel children with distinct ids and answers", async () => {
	const childIds: string[] = [];
	const h = await setup({
		onChildCreated: (childId) => {
			childIds.push(childId);
		},
	});
	let active = 0;
	let maxActive = 0;
	// Echo whichever task this child was given, after a delay: if the two child runs
	// execute one after another instead of overlapping, maxActive stays 1.
	const echoChild = async (ctx: unknown) => {
		const s = JSON.stringify(ctx);
		const tag = s.includes("TASK-ALPHA") ? "ALPHA" : s.includes("TASK-BETA") ? "BETA" : "UNKNOWN";
		active++;
		maxActive = Math.max(maxActive, active);
		await new Promise((r) => setTimeout(r, 200));
		active--;
		return fauxAssistantMessage(`CHILD-ANSWER-${tag}`);
	};
	h.faux.setResponses([
		h.record(
			fauxAssistantMessage(
				[
					fauxToolCall(DELEGATE_TOOL_NAME, { agent: "researcher", task: "investigate TASK-ALPHA" }, { id: "t1" }),
					fauxToolCall(DELEGATE_TOOL_NAME, { agent: "oracle", task: "investigate TASK-BETA" }, { id: "t2" }),
				],
				{ stopReason: "toolUse" },
			),
		),
		echoChild,
		echoChild,
		h.say("PARENT-DONE"),
	]);
	await h.send("delegate two things in parallel");
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("PARENT-DONE"), "parent finished; tail: " + t.slice(-1500));
	assert.ok(t.includes("CHILD-ANSWER-ALPHA"), "first child's answer reached the parent");
	assert.ok(t.includes("CHILD-ANSWER-BETA"), "second child's answer reached the parent");
	assert.equal(childIds.length, 2, "two child conversations were created");
	assert.notEqual(childIds[0], childIds[1], "parallel calls do not share a child (dedupe keys are per tool-call task)");
	assert.equal(maxActive, 2, "child runs overlapped instead of running one after another");
});
