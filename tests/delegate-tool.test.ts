// billion-context delegates port D5/D6: the `delegate` tool through a real Harness with the faux
// provider — foreground child answer, permission inheritance (child copies the parent agent
// minus the delegate extension), answer cap, unknown-role error, deadline.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { createCodingTools } from "@earendil-works/pi-durable/tools";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { obj } from "@earendil-works/pi-schema";
import { delegateExtension } from "../src/extensions/delegate/extension.ts";
import { KeepGoingSettings, keepGoingExtension } from "../src/agent/keep-going-hook.ts";
import { DELEGATE_ROLES, DELEGATE_ROLE_SPECS } from "../src/extensions/delegate/roles.ts";
import { delegateBudgetExtension } from "../src/extensions/delegate/budget.ts";
import type { DelegateBudgetRecord } from "../src/extensions/delegate/settings.ts";
import { DELEGATE_DETAILS_TASK_MAX, DELEGATE_MAX_ANSWER_CHARS, DELEGATE_CONTINUE_TOOL_NAME, DELEGATE_RESULT_ENTRY_KIND, DELEGATE_TOOL_NAME, DelegateCancelledSignal, DelegateLimiter, capDetailTask, childAnswerText, createDelegateTool, createDelegateTools, delegateLimitText, delegateReportText, delegateWaitText, findDelegateReceipt, foregroundCancelKey, foregroundDelegateText, requestDelegateCancel, runningSubagents } from "../src/extensions/delegate/tool.ts";
import * as delegateToolModule from "../src/extensions/delegate/tool.ts";
import { CCR_ELIDE_CHARS, elideLargeToolResults } from "../src/extensions/billion-context/nudge.ts";
const capAnswerFn = (delegateToolModule as unknown as { capAnswer?: (answer: string, childId: number | string) => string }).capAnswer;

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

async function setup(opts: { timeoutMs?: number; maxSubagents?: number; onChildCreated?: (childId: string, parentId: string, agent: string) => void; isStopped?: (parentId: string | number) => boolean; extraTools?: boolean; keepGoing?: boolean } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "pdw-delegate-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(createCodingTools());
	const budgets = new Map<string, DelegateBudgetRecord>();
	registry.install(delegateExtension({ timeoutMs: opts.timeoutMs, maxSubagents: opts.maxSubagents, onChildCreated: opts.onChildCreated, isStopped: opts.isStopped, budgetFor: (id) => budgets.get(id), onChildBudget: (id, rec) => { budgets.set(id, rec); } }));
	registry.install(delegateBudgetExtension({ budgetFor: (id) => budgets.get(String(id)) }));
	// The real app installs keep-going for every conversation (src/agent/harness.ts); opt in here to
	// reproduce the bare-DONE child loss that the plain setup cannot see.
	if (opts.keepGoing) registry.install(keepGoingExtension(new KeepGoingSettings(dir)));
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
	return { faux, harness, conv, seenCtx, record, tool, say, send, transcript, delegate, budgets };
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
	const childCtx = h.seenCtx[1] ?? "";
	assert.ok(childCtx.includes('"read"'), "child request offers the read tool");
	assert.ok(childCtx.includes('"write"'), "child inherits the parent's write tool");
	assert.ok(childCtx.includes('"edit"'), "child inherits the parent's edit tool");
	assert.equal(childCtx.includes('"delegate"'), false, "child request does not offer delegate (no subagent inception)");
});

test("delegate: with keep-going installed (as in the app), the child report reaches the parent instead of a bare DONE", async () => {
	const childIds: string[] = [];
	const childAgents: string[] = [];
	const h = await setup({ keepGoing: true, onChildCreated: (childId, _parentId, agent) => { childIds.push(childId); childAgents.push(agent); } });
	const parentAgent = (await h.conv.agent(BACKGROUND_CONTEXT)) as unknown as { extensions: { name: string }[] };
	assert.ok(parentAgent.extensions.map((e) => e.name).includes("keep-going"), "setup sanity: the parent really has keep-going installed");
	h.faux.setResponses([
		h.delegate("researcher", "investigate", "t1"),
		h.say("FINDINGS-IN-CHILD-REPORT"),
		h.say("PARENT-DONE"),
	]);
	await h.send("delegate please");
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("PARENT-DONE"), "parent finished; tail: " + t.slice(-1500));
	assert.ok(t.includes("FINDINGS-IN-CHILD-REPORT"), "the child's report itself is the delegate tool result, not a closing-only/bare-DONE follow-up");
	const child = await h.harness.conversation(childIds[0] as never, BACKGROUND_CONTEXT);
	const childAgent = (await child!.agent(BACKGROUND_CONTEXT)) as unknown as { extensions: { name: string }[] };
	const childNames = childAgent.extensions.map((e) => e.name);
	assert.equal(childNames.includes("delegate"), false, "child cannot create subagents");
	assert.equal(childNames.includes("keep-going"), false, "child is not keep-going continued after its report (its id has no settings entry, so the default-on hook would otherwise fire)");
	assert.deepEqual(childAgents, ["researcher"], "Card 4E: foreground onChildCreated carries the spawn spec's role for the child-chat banner");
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

test("delegate: child copies the parent's resolved agent (model, thinking, cwd), minus delegate and keep-going", async () => {
	const childIds: string[] = [];
	const h = await setup({ onChildCreated: (childId) => childIds.push(childId) });
	// Give the parent a distinctive configuration to copy: a thinking level, a cwd, a turn budget.
	await h.conv.configure({ thinkingLevel: "low", cwd: "/workspace/probe-folder", maxTurns: 7, instructions: "PARENT-INSTRUCTIONS" }, BACKGROUND_CONTEXT);
	const parentAgent = (await h.conv.agent(BACKGROUND_CONTEXT)) as unknown as {
		model: unknown;
		thinkingLevel: unknown;
		cwd: unknown;
		extensions: { name: string }[];
	};
	h.faux.setResponses([
		h.delegate("researcher", "investigate", "t1"),
		h.say("CHILD-ANSWER-TEXT"),
		h.say("PARENT-DONE"),
	]);
	await h.send("delegate please");
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("PARENT-DONE"), "parent finished; tail: " + t.slice(-1500));
	assert.equal(childIds.length, 1, "one child conversation was created");
	const child = await h.harness.conversation(childIds[0] as never, BACKGROUND_CONTEXT);
	assert.ok(child, "child conversation resolves by the registered id");
	const childAgent = (await child.agent(BACKGROUND_CONTEXT)) as unknown as {
		model: unknown;
		thinkingLevel: unknown;
		cwd: unknown;
		maxTurns: unknown;
		instructions: string;
		extensions: { name: string }[];
	};
	assert.deepEqual(childAgent.model, parentAgent.model, "child inherits the parent's model");
	assert.equal(childAgent.thinkingLevel, parentAgent.thinkingLevel, "child inherits the parent's thinking level");
	assert.equal(childAgent.cwd, parentAgent.cwd, "child inherits the parent's cwd (its folder)");
	assert.deepEqual(
		childAgent.extensions.map((e) => e.name),
		parentAgent.extensions.map((e) => e.name).filter((name) => name !== "delegate" && name !== "keep-going"),
		"child extension selection is the parent's minus delegate and keep-going",
	);
	assert.equal(childAgent.maxTurns, 50, "child turn budget is the role cap, not the parent's");
	assert.ok(childAgent.instructions.startsWith("You are a subagent"), "child instructions are the role prompt");
	assert.equal(childAgent.instructions.includes("PARENT-INSTRUCTIONS"), false, "parent instructions are replaced, not carried over");
});

test("delegate: role prompts say permissions are inherited except subagent creation", () => {
	for (const spec of Object.values(DELEGATE_ROLE_SPECS)) {
		assert.ok(spec.prompt.includes("same tools and permissions as the parent chat"), `${spec.role} prompt states inheritance`);
		assert.ok(spec.prompt.includes("cannot create subagents"), `${spec.role} prompt states the one exception`);
		assert.equal(spec.prompt.includes("cannot edit"), false, `${spec.role} prompt does not claim read-only`);
		assert.equal(spec.maxTurns, 50, `${spec.role} turn budget is 50`);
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

test("ANSWER-CAP: capped long answers pass elision as text, not a placeholder", () => {
	assert.equal(typeof capAnswerFn, "function", "capAnswer is exported for the elision pipeline test");
	const capAnswer = capAnswerFn!;
	assert.ok(DELEGATE_MAX_ANSWER_CHARS < CCR_ELIDE_CHARS, "answer cap stays below the elision threshold so the constants cannot collide");
	const asToolResult = (text: string) => {
		const entry: any = { id: 1, conversationId: 1, kind: "pi.tool", model: [{ role: "toolResult", toolCallId: "t1", toolName: "delegate", content: [{ type: "text", text }], timestamp: 0 }] };
		return { entry, message: structuredClone(entry.model[0]) };
	};
	for (const size of [15000, 900000]) {
		const capped = capAnswer("x".repeat(size), 7);
		assert.ok(capped.length <= CCR_ELIDE_CHARS, "capped " + size + " answer fits under elision: " + capped.length + " <= " + CCR_ELIDE_CHARS);
		const { entry, message } = asToolResult(capped);
		const out: any[] = elideLargeToolResults([message], [entry]) as any[];
		const text = out[0].content[0].text as string;
		assert.ok(!text.includes("Large tool result elided"), "parent sees the capped text, not a placeholder, for size " + size);
		assert.ok(text.includes("full answer is in child chat 7"), "closing pointer survives for size " + size);
	}
	const small = "y".repeat(11400);
	assert.equal(capAnswer(small, 7), small, "an 11400 char answer is unchanged by the cap");
	const smallRt = asToolResult(small);
	const smallOut: any[] = elideLargeToolResults([smallRt.message], [smallRt.entry]) as any[];
	assert.equal(smallOut[0].content[0].text, small, "an 11400 char answer is unchanged by elision");
});


	test("delegate: an unknown role (an unlisted name) is an error result, not a crash", async () => {
	const h = await setup();
	h.faux.setResponses([h.delegate("worker", "edit something", "t1"), h.say("PARENT-AFTER-ERROR")]);
	await h.send("delegate please");
	const t = await h.transcript("PARENT-AFTER-ERROR");
	assert.ok(t.includes("PARENT-AFTER-ERROR"), "parent continued after the error result");
	// DG3: the agent enum makes the harness reject the call before execute() runs, and the
	// validation error the model receives names the valid roles (verified against the installed
	// pi-ai/pi-schema validator). The test expectation changed from the old execute-time
	// "Unknown delegate role" text because that path is now unreachable for model calls.
	assert.ok(t.includes("expected one of"), "validation error reaches the parent transcript");
	for (const role of DELEGATE_ROLES) assert.ok(t.includes(role), `error names valid role ${role}`);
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

test("delegate: tool description tells the model independent calls can run in parallel in one block", () => {
	const description = String(createDelegateTool().description ?? "");
	assert.match(description, /same block so they run in parallel/);
	assert.match(description, /answers together/);
	assert.match(description, /full extra model run/);
	assert.match(description, /do not depend on each other's results/);
	assert.match(description, /inherits this chat's tools and permissions exactly/);
	assert.match(description, /cannot create subagents of its own/);
	assert.equal(description.includes("read-only"), false, "description no longer calls subagents read-only");
	// DG1: every role's one-line summary is in the description, built from DELEGATE_ROLE_SPECS.
	for (const spec of Object.values(DELEGATE_ROLE_SPECS)) {
		assert.ok(description.includes(`${spec.role}: ${spec.summary}`), `${spec.role} summary appears in the description`);
	}
	// DG2: the self-contained-task rule is last; the cost phrase sits in the middle, not at the end.
	assert.ok(description.trimEnd().endsWith("what to report back."), "description ends with the self-contained-task rule");
	assert.ok(description.indexOf("full extra model run") < description.indexOf("cannot see this conversation"), "cost phrase is not the last thing the model reads");
});

test("delegate: parameter schema lists the roles as an enum and describes both parameters (DG3)", () => {
	const params = createDelegateTool().parameters as unknown as {
		properties: Record<string, { enum?: string[]; description?: string }>;
	};
	assert.deepEqual(params.properties.agent?.enum, [...DELEGATE_ROLES], "agent is an enum of the four roles");
	assert.ok(params.properties.agent?.description?.includes("role"), "agent parameter is described");
	assert.ok(params.properties.task?.description?.includes("self-contained"), "task parameter is described");
});

test("delegate: <delegation> section renders with the switch on, not off, and not for a child (DG4)", async () => {
	const on = await setup();
	on.faux.setResponses([on.delegate("reviewer", "review the thing", "t1"), on.say("CHILD-ANSWER"), on.say("PARENT-DONE")]);
	await on.send("delegate please");
	const t = await on.transcript("PARENT-DONE");
	assert.ok(t.includes("PARENT-DONE"), "parent finished; tail: " + t.slice(-1500));
	assert.ok((on.seenCtx[0] ?? "").includes("<delegation>"), "parent system prompt carries the section when the switch is on");
	assert.ok((on.seenCtx[0] ?? "").includes("Account for every delegate"), "guidance text is present");
	assert.equal((on.seenCtx[1] ?? "").includes("<delegation>"), false, "child request has no delegation section (delegate stripped)");

	const off = await setup();
	await off.conv.configure({ extensions: { remove: [defineExtension({ name: "delegate", tools: [] })] } }, BACKGROUND_CONTEXT);
	off.faux.setResponses([off.say("PLAIN-DONE")]);
	await off.send("hello");
	assert.equal((off.seenCtx[0] ?? "").includes("<delegation>"), false, "no section when the switch is off");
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

// The delegate tool-result message in a transcript JSON string, for details assertions.
function delegateResultMessage(transcriptJson: string) {
	const entries = JSON.parse(transcriptJson) as Array<{ model?: Array<Record<string, unknown>> }>;
	for (const e of entries) {
		for (const m of e.model ?? []) if (m.role === "toolResult" && m.toolName === DELEGATE_TOOL_NAME) return m;
	}
	return undefined;
}

test("delegate visibility: a finished result carries details {agent,status,conversationId} for the UI", async () => {
	const childIds: string[] = [];
	const h = await setup({ onChildCreated: (childId) => childIds.push(childId) });
	h.faux.setResponses([
		h.delegate("researcher", "investigate for visibility", "t1"),
		h.say("CHILD-ANSWER-TEXT"),
		h.say("PARENT-DONE"),
	]);
	await h.send("delegate please");
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("PARENT-DONE"), "parent finished; tail: " + t.slice(-1500));
	assert.equal(childIds.length, 1, "one child conversation was created");
	const msg = delegateResultMessage(t);
	assert.ok(msg, "transcript carries the delegate tool-result message");
	assert.deepEqual(msg.details, { agent: "researcher", status: "done", conversationId: Number(childIds[0]) }, "result details name the child chat for the Open-subagent button");
});

test("delegate visibility: a timed-out result carries timeout details naming the child chat", async () => {
	const childIds: string[] = [];
	const h = await setup({ timeoutMs: 80, onChildCreated: (childId) => childIds.push(childId) });
	const hang = async (_ctx: unknown) => {
		await new Promise((r) => setTimeout(r, 400));
		return fauxAssistantMessage("LATE-CHILD-ANSWER");
	};
	h.faux.setResponses([h.delegate("oracle", "hang", "t1"), hang, h.say("PARENT-AFTER-TIMEOUT")]);
	await Promise.race([h.send("delegate please"), new Promise((r) => setTimeout(r, 3000))]);
	const t = await h.transcript("PARENT-AFTER-TIMEOUT");
	assert.ok(t.includes("PARENT-AFTER-TIMEOUT"), "parent continued after the timeout error result");
	const msg = delegateResultMessage(t);
	assert.ok(msg, "transcript carries the delegate tool-result message");
	assert.deepEqual(msg.details, { agent: "oracle", status: "timeout", conversationId: Number(childIds[0]) }, "timeout details still name the partial child transcript");
});

test("delegate: childAnswerText falls back past a bare-DONE newest message to the earlier report", () => {
	const entry = (text: string, toolCall = false) => ({
		model: [{ role: "assistant", content: [...(text ? [{ type: "text", text }] : []), ...(toolCall ? [{ type: "toolCall", name: "read" }] : [])] }],
	});
	// Entries arrive newest-first (scanEntries descending), as both call sites pass them.
	assert.equal(childAnswerText([entry("findings\nDONE")]), "findings\nDONE", "a substantive newest answer is returned unchanged, DONE line included");
	assert.equal(childAnswerText([entry("DONE"), entry("the actual report")]), "the actual report", "a bare DONE carries no report: use the earlier one");
	assert.equal(childAnswerText([entry("**DONE**"), entry("report\nDONE")]), "report\nDONE", "a dressed-up DONE line is still only a marker");
	assert.equal(
		childAnswerText([entry("DONE"), entry("checking the file", true), entry("the actual report")]),
		"the actual report",
		"prefer the earlier report over mid-work narration that accompanied a tool call",
	);
	assert.equal(childAnswerText([entry("DONE"), entry("DONE")]), "", "no substantive text anywhere: empty, so callers show the empty-answer text");
	assert.equal(childAnswerText([]), "", "no entries at all: empty");
	assert.equal(childAnswerText([{ model: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }]), "", "non-assistant entries are ignored");
});

test("delegate visibility: runningSubagents reads sleeping/running delegate slots and drops the rest", () => {
	const docs = (tools: unknown) => ({ "pi.live": { tools } }) as Record<string, unknown>;
	assert.deepEqual(runningSubagents(undefined), []);
	assert.deepEqual(runningSubagents({}), []);
	assert.deepEqual(runningSubagents(docs("nope")), []);
	assert.deepEqual(
		runningSubagents(docs([
			{ name: "delegate", status: "sleeping", taskId: 7, details: { conversationId: 42, agent: "researcher", task: "investigate visibility" } },
			{ name: "delegate", status: "running", taskId: 8, details: { conversationId: "43", agent: "oracle" } },
			{ name: "delegate", status: "done", taskId: 9, details: { conversationId: 44, agent: "planner", task: "finished" } },
			{ name: "ask_user", status: "sleeping", taskId: 10, details: { conversationId: 45, agent: "researcher" } },
			{ name: "delegate", status: "sleeping", taskId: "11", details: { conversationId: 46, agent: "researcher" } },
			{ name: "delegate", status: "sleeping", taskId: 12, details: { agent: "researcher" } },
			{ name: "delegate", status: "sleeping", taskId: 13 },
			null,
		])),
		[
			{ taskId: 7, conversationId: 42, agent: "researcher", task: "investigate visibility" },
			{ taskId: 8, conversationId: "43", agent: "oracle", task: "" },
		],
		"only live delegate slots with details survive; a missing task defaults to empty",
	);
});

test("delegate visibility: spawn-details task text is capped at the bound", () => {
	assert.equal(capDetailTask("short task"), "short task");
	const exact = "y".repeat(DELEGATE_DETAILS_TASK_MAX);
	assert.equal(capDetailTask(exact), exact, "a task at the bound stays whole");
	const capped = capDetailTask("y".repeat(DELEGATE_DETAILS_TASK_MAX + 100));
	assert.equal(capped, `${"y".repeat(DELEGATE_DETAILS_TASK_MAX)}…`, "an over-bound task is sliced and ellipsised for the stored details");
});

test("delegate limiter: slots are unique per key, freed on release, and the cap refuses new keys", () => {
	const limiter = new DelegateLimiter(() => 2);
	assert.equal(limiter.tryAcquire("a"), true);
	assert.equal(limiter.tryAcquire("b"), true);
	assert.equal(limiter.tryAcquire("a"), true, "re-acquiring a held key (replay rerun) reuses its slot");
	assert.equal(limiter.tryAcquire("c"), false, "a third distinct run is over the cap");
	assert.equal(limiter.size, 2);
	limiter.release("a");
	assert.equal(limiter.tryAcquire("c"), true, "a freed slot can be taken");
	limiter.release("never-held");
	assert.equal(limiter.size, 2, "releasing an unknown key is a no-op");
	assert.match(delegateLimitText(2, 2), /Maximum subagents running \(2\) reached/);
});

test("delegate: a spawn over the global max subagents is refused and creates no child", async () => {
	const childIds: string[] = [];
	const h = await setup({ maxSubagents: 1, onChildCreated: (childId) => childIds.push(childId) });
	const slowChild = async (_ctx: unknown) => {
		await new Promise((r) => setTimeout(r, 250));
		return fauxAssistantMessage("FIRST-CHILD-ANSWER");
	};
	// Two foreground calls in one block with a cap of 1: the first takes the only slot, the
	// second is refused with the limit error instead of spawning another child.
	h.faux.setResponses([
		h.record(
			fauxAssistantMessage(
				[
					fauxToolCall(DELEGATE_TOOL_NAME, { agent: "researcher", task: "first task" }, { id: "t1" }),
					fauxToolCall(DELEGATE_TOOL_NAME, { agent: "oracle", task: "second task" }, { id: "t2" }),
				],
				{ stopReason: "toolUse" },
			),
		),
		slowChild,
		h.say("PARENT-DONE"),
	]);
	await h.send("delegate two things with a cap of one");
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("PARENT-DONE"), "parent finished; tail: " + t.slice(-1500));
	assert.ok(t.includes("FIRST-CHILD-ANSWER"), "the admitted child's answer reached the parent");
	assert.ok(t.includes("Maximum subagents running (1) reached"), "the over-cap spawn is refused with the limit text");
	assert.equal(childIds.length, 1, "only the admitted spawn created a child conversation");
});

test("delegate phase 2: the bundle registers delegate/delegate_continue/delegate_wait/delegate_cancel and anchor+reporter tasks", async () => {
	const { createDelegateTools } = await import("../src/extensions/delegate/tool.ts");
	const bundle = createDelegateTools();
	assert.deepEqual(bundle.tools.map((t) => t.name), ["delegate", "delegate_continue", "delegate_wait", "delegate_cancel"]);
	assert.deepEqual(bundle.tasks.map((t) => (t as unknown as { definition: { name: string } }).definition.name), ["delegate-anchor", "delegate-reporter"]);
	assert.equal(typeof bundle.delegateTool.execute, "function");
	const { delegateReportText, delegateWaitText } = await import("../src/extensions/delegate/tool.ts");
	assert.ok(delegateReportText({ runId: "run-x", agent: "oracle", status: "done", conversationId: 9, answer: "A" }).startsWith("[Background subagent oracle finished] Run run-x, child chat 9."));
	assert.ok(delegateWaitText({ runId: "run-x", agent: "oracle", status: "cancelled", conversationId: 9 }).includes("ended with status cancelled"));
});

test("delegate phase 2: a background delegate returns at once and its reporter posts the answer back", async () => {
	const childIds: string[] = [];
	const h = await setup({ onChildCreated: (childId) => childIds.push(childId) });
	const router = async (ctx: unknown) => {
		const s = JSON.stringify(ctx);
		if (s.includes("You are a subagent")) {
			await new Promise((r) => setTimeout(r, 300));
			return fauxAssistantMessage("BG-CHILD-ANSWER");
		}
		if (s.includes("[Background subagent")) return fauxAssistantMessage("PARENT-GOT-REPORT");
		if (s.includes("Background delegate researcher started")) return fauxAssistantMessage("PARENT-CONTINUED");
		return fauxAssistantMessage([fauxToolCall(DELEGATE_TOOL_NAME, { agent: "researcher", task: "bg investigate", background: true }, { id: "t1" })], { stopReason: "toolUse" });
	};
	h.faux.setResponses([router, router, router, router, router, router]);
	await h.send("delegate in the background");
	const t = await h.transcript("PARENT-GOT-REPORT");
	assert.ok(t.includes("PARENT-CONTINUED"), "parent finished its first turn without waiting for the child; tail: " + t.slice(-1500));
	assert.ok(t.includes("Background delegate researcher started (run run-t1)"), "the spawn result names the run id");
	assert.ok(t.includes("[Background subagent researcher finished]"), "the reporter follow-up landed in the parent chat");
	assert.ok(t.includes("BG-CHILD-ANSWER"), "the child's answer was posted back");
	assert.match(t, /"delegateReport":\{"agent":"researcher","status":"done","runId":"run-t1"/, "the reporter entry carries server-side report data so the client collapses it instead of showing a user box");
	assert.ok(t.includes("PARENT-GOT-REPORT"), "the parent answered the reporter follow-up");
	assert.equal(childIds.length, 1, "exactly one child conversation was created");
	const childCtx = h.seenCtx.find((c) => c.includes("You are a subagent")) ?? "";
	assert.equal(childCtx.includes('"delegate"'), false, "the background child still cannot delegate");
});

test("delegate phase 2 (bug E follow-up): a stopped parent parks its reporter until the marker clears", async () => {
	let stopped = true;
	const h = await setup({ isStopped: () => stopped });
	const router = async (ctx: unknown) => {
		const s = JSON.stringify(ctx);
		if (s.includes("You are a subagent")) {
			await new Promise((r) => setTimeout(r, 300));
			return fauxAssistantMessage("BG-CHILD-ANSWER");
		}
		if (s.includes("[Background subagent")) return fauxAssistantMessage("PARENT-GOT-REPORT");
		if (s.includes("Background delegate researcher started")) return fauxAssistantMessage("PARENT-CONTINUED");
		return fauxAssistantMessage([fauxToolCall(DELEGATE_TOOL_NAME, { agent: "researcher", task: "bg investigate", background: true }, { id: "t1" })], { stopReason: "toolUse" });
	};
	h.faux.setResponses([router, router, router, router, router, router]);
	await h.send("delegate in the background");
	const continued = await h.transcript("PARENT-CONTINUED");
	assert.ok(continued.includes("PARENT-CONTINUED"), "parent continued without waiting for the child");
	// Child finishes ~300ms in; the reporter re-checks its park every 1s while stopped. Give
	// it several poll cycles: the report must NOT land while the marker is set.
	await new Promise((r) => setTimeout(r, 2500));
	const held = await h.transcript("PARENT-CONTINUED");
	assert.equal(held.includes("[Background subagent researcher finished]"), false, "no report posted while stopped; tail: " + held.slice(-800));
	stopped = false;
	const t = await h.transcript("PARENT-GOT-REPORT");
	assert.ok(t.includes("[Background subagent researcher finished]"), "report released after the marker cleared; tail: " + t.slice(-1500));
	assert.ok(t.includes("BG-CHILD-ANSWER"), "the child's answer was posted back after release");
});

test("delegate phase 2: a background report steers into a busy parent run instead of waiting for its answer", async () => {
	// The parent is parked in a slow foreground delegate when the background child finishes.
	// The reporter steers: the report places after that tool round, inside the same run, so the
	// parent's next request already carries it. With the old follow-up admit the parent would
	// answer first (PREMATURE-ANSWER) and the report would only start a second run afterwards.
	const h = await setup();
	const router = async (ctx: unknown) => {
		const s = JSON.stringify(ctx);
		if (s.includes("You are a subagent") && s.includes("bg investigate")) {
			await new Promise((r) => setTimeout(r, 300));
			return fauxAssistantMessage("BG-CHILD-ANSWER");
		}
		if (s.includes("You are a subagent") && s.includes("fg investigate")) {
			await new Promise((r) => setTimeout(r, 1000));
			return fauxAssistantMessage("FG-CHILD-ANSWER");
		}
		if (s.includes("[Background subagent")) return fauxAssistantMessage("STEER-IN-SAME-RUN");
		if (s.includes("Background delegate researcher started")) return fauxAssistantMessage([fauxToolCall(DELEGATE_TOOL_NAME, { agent: "oracle", task: "fg investigate" }, { id: "t2" })], { stopReason: "toolUse" });
		if (s.includes("FG-CHILD-ANSWER")) return fauxAssistantMessage("PREMATURE-ANSWER");
		return fauxAssistantMessage([fauxToolCall(DELEGATE_TOOL_NAME, { agent: "researcher", task: "bg investigate", background: true }, { id: "t1" })], { stopReason: "toolUse" });
	};
	h.faux.setResponses([router, router, router, router, router, router]);
	await h.send("delegate both ways");
	const t = await h.transcript("STEER-IN-SAME-RUN");
	assert.ok(t.includes("STEER-IN-SAME-RUN"), "parent answered with the report in context; tail: " + t.slice(-1500));
	assert.equal(t.includes("PREMATURE-ANSWER"), false, "the parent did not answer before receiving the report (follow-up behaviour)");
	assert.ok(t.indexOf("[Background subagent researcher finished]") < t.indexOf("STEER-IN-SAME-RUN"), "the report entry precedes the same-run answer");
	assert.ok(t.includes("Background delegate researcher started (run run-t1)"), "the background spawn named its run id");
});

test("delegate phase 2 (PR2): a background delegate's child is recorded under its parent (onChildCreated carries the parent id)", async () => {
	// The server's registration (src/server.ts) maps onChildCreated(childId, parentId) to
	// chatFolders[childId] = effectiveFolderOf(parentId), so the child lands in the parent's folder.
	// Foreground spawns pinned this already; the background (anchor-task) spawn path must fire the
	// same callback with the parent id, or the child would fall back to its own unfiled folder.
	const pairs: [string, string, string][] = [];
	const h = await setup({ onChildCreated: (childId, parentId, agent) => pairs.push([childId, parentId, agent]) });
	const parentId = String((h.conv as unknown as { id: unknown }).id);
	const router = async (ctx: unknown) => {
		const s = JSON.stringify(ctx);
		if (s.includes("You are a subagent")) return fauxAssistantMessage("BG-CHILD-ANSWER");
		if (s.includes("[Background subagent")) return fauxAssistantMessage("PARENT-GOT-REPORT");
		if (s.includes("Background delegate researcher started")) return fauxAssistantMessage("PARENT-CONTINUED");
		return fauxAssistantMessage([fauxToolCall(DELEGATE_TOOL_NAME, { agent: "researcher", task: "bg folder check", background: true }, { id: "t1" })], { stopReason: "toolUse" });
	};
	h.faux.setResponses([router, router, router, router, router, router]);
	await h.send("delegate in the background");
	const t = await h.transcript("PARENT-GOT-REPORT");
	assert.ok(t.includes("PARENT-GOT-REPORT"), "the background run reported back; tail: " + t.slice(-1500));
	assert.equal(pairs.length, 1, "exactly one child was created and recorded");
	assert.equal(pairs[0]![1], parentId, "the recorded parent is the delegating chat, so the server files the child in the parent's folder");
	assert.notEqual(pairs[0]![0], parentId, "the child is its own conversation");
	assert.equal(pairs[0]![2], "researcher", "Card 4E: background onChildCreated carries the spawn agent for the child-chat banner");
});

test("delegate phase 2 (Card 4F): cancelling a parked foreground delegate wakes the parent as cancelled and frees the slot", async () => {
	const h = await setup({ maxSubagents: 1 });
	const slowChild = async (_ctx: unknown) => {
		await new Promise((r) => setTimeout(r, 900));
		return fauxAssistantMessage("LATE-CHILD-ANSWER");
	};
	h.faux.setResponses([
		h.delegate("researcher", "slow task to cancel", "t1"),
		slowChild,
		h.delegate("oracle", "second task after cancel", "t2"),
		h.say("SECOND-CHILD-ANSWER"),
		h.say("PARENT-DONE"),
	]);
	const sending = h.send("delegate a slow task");
	// Poll the parent's live docs for the parked foreground slot, then signal it exactly as the
	// server's delegate-cancel handler does (src/server.ts).
	let row: { taskId: unknown; conversationId: unknown } | undefined;
	for (let i = 0; i < 60 && !row; i++) {
		const watch = await h.conv.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		row = runningSubagents(watch.value.docs)[0] as { taskId: unknown; conversationId: unknown } | undefined;
		watch.stop?.();
		if (!row) await new Promise((r) => setTimeout(r, 50));
	}
	assert.ok(row, "the foreground delegate appears as a running subagent slot");
	const delivered = await h.harness.signal(row!.taskId as never, DelegateCancelledSignal, foregroundCancelKey(row!.taskId as string), { runId: foregroundCancelKey(row!.taskId as string) }, BACKGROUND_CONTEXT);
	assert.ok(delivered === "delivered" || delivered === "duplicate", `the cancel signal is delivered to the parked tool (got ${String(delivered)})`);
	await sending;
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("was cancelled"), "the parent sees the cancelled delegate result; tail: " + t.slice(-1500));
	assert.ok(t.includes("SECOND-CHILD-ANSWER"), "with max 1, the follow-up spawn is admitted only because cancel freed the slot");
	assert.equal(t.includes("Maximum subagents running (1) reached"), false, "no over-cap refusal after the cancel");
});

test("delegate phase 2 (Card 4F): requestDelegateCancel by child id cancels a background run; unknown id is not_found", async () => {
	const childIds: string[] = [];
	const h = await setup({ onChildCreated: (childId) => childIds.push(childId) });
	const parentId = String((h.conv as unknown as { id: unknown }).id);
	const adapter = { conversationId: parentId, commit: (change: never, ctx: unknown) => h.conv.commit(change, ctx as never) };
	assert.deepEqual(await requestDelegateCancel(adapter as never, BACKGROUND_CONTEXT, { conversationId: "999999" }), { outcome: "not_found" }, "an unknown child id finds no anchor");
	const router = async (ctx: unknown) => {
		const s = JSON.stringify(ctx);
		if (s.includes("You are a subagent")) { await new Promise((r) => setTimeout(r, 600)); return fauxAssistantMessage("BG-LATE-ANSWER"); }
		if (s.includes("[Background subagent")) return fauxAssistantMessage("PARENT-GOT-REPORT");
		if (s.includes("Background delegate researcher started")) return fauxAssistantMessage("PARENT-CONTINUED");
		return fauxAssistantMessage([fauxToolCall("delegate", { agent: "researcher", task: "bg cancel check", background: true }, { id: "t1" })], { stopReason: "toolUse" });
	};
	h.faux.setResponses([router, router, router, router, router, router, router, router]);
	const sending = h.send("delegate in the background");
	for (let i = 0; i < 60 && childIds.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
	assert.equal(childIds.length, 1, "the background child was spawned");
	const outcome = await requestDelegateCancel(adapter as never, BACKGROUND_CONTEXT, { conversationId: childIds[0] });
	assert.equal(outcome.outcome, "cancelling", "the anchor was signalled");
	await sending;
	const t = await h.transcript("PARENT-GOT-REPORT");
	assert.ok(t.includes("cancelled"), "the background report says cancelled; tail: " + t.slice(-1500));
	assert.equal(t.includes("BG-LATE-ANSWER"), false, "the aborted child's late answer never reaches the parent");
});

test("delegate phase 2 (Card 4F): bundle counts() reports running/max from the limiter and the live max getter", () => {
	let max = 2;
	const bundle = createDelegateTools({ maxSubagents: () => max });
	assert.deepEqual(bundle.counts(), { running: 0, max: 2 });
	max = 5;
	assert.deepEqual(bundle.counts(), { running: 0, max: 5 }, "max follows the settings getter");
});

test("delegate phase 2: delegate_wait blocks for a background run and returns its answer", async () => {
	const h = await setup({});
	const router = async (ctx: unknown) => {
		const s = JSON.stringify(ctx);
		if (s.includes("You are a subagent")) {
			await new Promise((r) => setTimeout(r, 250));
			return fauxAssistantMessage("BG-WAIT-ANSWER");
		}
		if (s.includes("[Background subagent")) return fauxAssistantMessage("PARENT-GOT-REPORT");
		if (s.includes("Background delegate researcher started")) return fauxAssistantMessage([fauxToolCall("delegate_wait", { runId: "run-t1" }, { id: "t2" })], { stopReason: "toolUse" });
		return fauxAssistantMessage([fauxToolCall(DELEGATE_TOOL_NAME, { agent: "researcher", task: "bg work to wait on", background: true }, { id: "t1" })], { stopReason: "toolUse" });
	};
	h.faux.setResponses([router, router, router, router, router, router, router, router]);
	await h.send("delegate in background and wait for it");
	const t = await h.transcript("PARENT-GOT-REPORT");
	assert.ok(t.includes("BG-WAIT-ANSWER"), "the wait result carries the child's answer; tail: " + t.slice(-1500));
	assert.ok(t.includes("PARENT-GOT-REPORT"), "the reporter steered the same answer in right after the wait's tool round (duplicate delivery, as documented)");
});

test("delegate phase 2: delegate_cancel stops a background run and the wait reports cancelled", async () => {
	const childIds: string[] = [];
	const h = await setup({ onChildCreated: (childId) => childIds.push(childId) });
	const router = async (ctx: unknown) => {
		const s = JSON.stringify(ctx);
		if (s.includes("You are a subagent")) {
			await new Promise((r) => setTimeout(r, 700));
			return fauxAssistantMessage("BG-LATE-ANSWER");
		}
		if (s.includes("[Background subagent")) return fauxAssistantMessage("PARENT-GOT-CANCEL-REPORT");
		if (s.includes("Cancellation requested")) return fauxAssistantMessage([fauxToolCall("delegate_wait", { runId: "run-t1" }, { id: "t3" })], { stopReason: "toolUse" });
		if (s.includes("Background delegate researcher started")) return fauxAssistantMessage([fauxToolCall("delegate_cancel", { runId: "run-t1" }, { id: "t2" })], { stopReason: "toolUse" });
		return fauxAssistantMessage([fauxToolCall(DELEGATE_TOOL_NAME, { agent: "researcher", task: "bg work to cancel", background: true }, { id: "t1" })], { stopReason: "toolUse" });
	};
	h.faux.setResponses([router, router, router, router, router, router, router, router]);
	await h.send("delegate in background then cancel it");
	const t = await h.transcript("PARENT-GOT-CANCEL-REPORT");
	assert.ok(t.includes("Cancellation requested for background delegate researcher (run run-t1)"), "cancel was accepted; tail: " + t.slice(-1500));
	assert.ok(t.includes("ended with status cancelled"), "the wait reported the run cancelled");
	assert.ok(t.includes("PARENT-GOT-CANCEL-REPORT"), "the cancelled report steered into the same run right after the wait returned");
	assert.equal(t.includes("BG-LATE-ANSWER"), false, "the cancelled child's late answer never landed");
	assert.equal(childIds.length, 1, "exactly one child conversation was created");
});

test("delegate phase 2: background spawns draw from the same global cap", async () => {
	const childIds: string[] = [];
	const h = await setup({ maxSubagents: 1, onChildCreated: (childId) => childIds.push(childId) });
	const router = async (ctx: unknown) => {
		const s = JSON.stringify(ctx);
		if (s.includes("You are a subagent")) {
			await new Promise((r) => setTimeout(r, 150));
			return fauxAssistantMessage("BG-ONE-ANSWER");
		}
		if (s.includes("[Background subagent")) return fauxAssistantMessage("PARENT-GOT-REPORT");
		if (s.includes("Maximum subagents running (1) reached")) return fauxAssistantMessage("PARENT-DONE-AFTER-LIMIT");
		return fauxAssistantMessage(
			[
				fauxToolCall(DELEGATE_TOOL_NAME, { agent: "researcher", task: "bg one", background: true }, { id: "t1" }),
				fauxToolCall(DELEGATE_TOOL_NAME, { agent: "oracle", task: "bg two", background: true }, { id: "t2" }),
			],
			{ stopReason: "toolUse" },
		);
	};
	h.faux.setResponses([router, router, router, router, router, router, router, router]);
	await h.send("start two background delegates with a cap of one");
	const t = await h.transcript("PARENT-GOT-REPORT");
	assert.ok(t.includes("Maximum subagents running (1) reached"), "the second background spawn was refused; tail: " + t.slice(-1500));
	assert.ok(t.includes("BG-ONE-ANSWER"), "the admitted background child's answer was reported");
	assert.equal(childIds.length, 1, "only the admitted background spawn created a child");
});

test("delegate phase 2: delegate_wait for an unknown run is an error result, not a crash", async () => {
	const h = await setup({});
	h.faux.setResponses([h.tool("delegate_wait", { runId: "run-nope" }, "t1"), h.say("PARENT-AFTER-UNKNOWN-WAIT")]);
	await h.send("wait for a run that does not exist");
	const t = await h.transcript("PARENT-AFTER-UNKNOWN-WAIT");
	assert.ok(t.includes("PARENT-AFTER-UNKNOWN-WAIT"), "parent continued after the unknown-run error; tail: " + t.slice(-1500));
	assert.ok(t.includes("No background delegate run"), "the error names the problem");
});

test("WORKFLOW delegate record-first rule: first tool call after a delegate return records verdict+findings in NOTES (L1092)", () => {
	const workflow = readFileSync(new URL("../docs/agents/WORKFLOW.md", import.meta.url), "utf8");
	const sectionStart = workflow.indexOf("## Delegate reports: record first");
	assert.ok(sectionStart !== -1, "WORKFLOW.md has the delegate record-first section");
	const sectionEnd = workflow.indexOf("\n## ", sectionStart + 1);
	const section = workflow.slice(sectionStart, sectionEnd === -1 ? undefined : sectionEnd);
	assert.match(section, /first tool call/);
	assert.match(section, /before any other step/);
	assert.match(section, /verdict\/outcome/);
	assert.match(section, /severity \+ file:line/);
	assert.match(section, /without the report/);
	assert.match(section, /Do not analyse, reply, or start other work first/);
	assert.match(section, /PLAN L1092/);
	// LOW-1 (fresh review): also guard the NOTES target, the return-type enumeration, and the reconstructable-substance requirement.
	assert.match(section, /docs\/agents\/NOTES\.md/);
	assert.match(section, /foreground result, background steer, or `delegate_wait` return/);
	assert.match(section, /enough substance to reconstruct the result/);
});

test("bug hunt: requestDelegateCancel pages past the first 100 anchors to find an older run", async () => {
	// 150 anchor records; the target is beyond the first page (100) of the descending scan.
	const records = Array.from({ length: 150 }, (_, i) => ({
		id: `task-${i}`,
		input: { runId: `run-${i}`, agent: "researcher", task: "t" },
		state: { checkpoint: { phase: "wait", childId: 1000 + i } },
	}));
	records[140] = { id: "task-target", input: { runId: "run-target", agent: "reviewer", task: "t" }, state: { checkpoint: { phase: "wait", childId: 4242 } } } as never;
	let scanCalls = 0;
	const signalled: unknown[] = [];
	const tx = {
		scanTasks: async (_query: unknown, limit: number, cursor?: { offset?: number }) => {
			scanCalls++;
			const off = cursor?.offset ?? 0;
			const items = records.slice(off, off + limit);
			return off + limit < records.length ? { items, next: { offset: off + limit } } : { items };
		},
		signal: async (id: unknown, _signal: unknown, _payload: unknown, payload: unknown) => { signalled.push({ id, payload }); },
	};
	const apiLike = { conversationId: "parent-1", commit: async (change: never) => (change as (t: typeof tx) => unknown)(tx) };
	const outcome = await requestDelegateCancel(apiLike as never, BACKGROUND_CONTEXT as never, { runId: "run-target" });
	assert.equal(outcome.outcome, "cancelling", "an anchor beyond the first 100 is still found and signalled");
	assert.ok(scanCalls >= 2, `scan paged past the first page (calls=${scanCalls})`);
	assert.equal(signalled.length, 1, "exactly the target anchor was signalled");
	const missing = await requestDelegateCancel(apiLike as never, BACKGROUND_CONTEXT as never, { runId: "run-does-not-exist" });
	assert.equal(missing.outcome, "not_found", "an unknown runId still scans to exhaustion and reports not_found");
});

// DELEGATE-FOLD DF2: durable receipt entry + findDelegateReceipt fallbacks.
function receiptApiLike(entries: { kind: string; data?: unknown }[]) {
	const tx = {
		scanTasks: async () => ({ items: [] }),
		scanEntries: async (_query: unknown, limit: number, cursor?: { offset?: number }) => {
			const off = cursor?.offset ?? 0;
			const items = entries.slice(off, off + limit);
			return off + limit < entries.length ? { items, next: { offset: off + limit } } : { items };
		},
		signal: async () => {},
	};
	return { conversationId: "parent-1", commit: async (change: never) => (change as (t: typeof tx) => unknown)(tx) };
}

const RECEIPT_DATA = { runId: "run-t1", agent: "researcher", status: "done", conversationId: 4242, answer: "RECEIPT-ANSWER" };

test("DELEGATE-FOLD DF2: findDelegateReceipt matches by runId and by child id, skips other kinds, misses cleanly", async () => {
	const entries = [
		{ kind: "some.other.entry", data: { ...RECEIPT_DATA } },
		{ kind: DELEGATE_RESULT_ENTRY_KIND, data: { ...RECEIPT_DATA } },
	];
	const apiLike = receiptApiLike(entries) as never;
	assert.deepEqual(await findDelegateReceipt(apiLike, BACKGROUND_CONTEXT as never, { runId: "run-t1" }), RECEIPT_DATA, "by runId");
	assert.deepEqual(await findDelegateReceipt(apiLike, BACKGROUND_CONTEXT as never, { conversationId: "4242" }), RECEIPT_DATA, "by child id (string ref vs numeric data)");
	assert.equal(await findDelegateReceipt(apiLike, BACKGROUND_CONTEXT as never, { runId: "run-nope" }), undefined, "unknown runId misses");
	assert.equal(await findDelegateReceipt(apiLike, BACKGROUND_CONTEXT as never, {}), undefined, "no refs misses without scanning");
	const otherKindOnly = receiptApiLike([{ kind: "some.other.entry", data: { ...RECEIPT_DATA } }]) as never;
	assert.equal(await findDelegateReceipt(otherKindOnly, BACKGROUND_CONTEXT as never, { runId: "run-t1" }), undefined, "a matching payload under another kind is not a receipt");
	// Reviewer LOW: corrupt payloads are skipped, not returned to the text builders; paging works past one page.
	const malformedThenValid = receiptApiLike([
		{ kind: DELEGATE_RESULT_ENTRY_KIND, data: { ...RECEIPT_DATA, answer: 42 } },
		{ kind: DELEGATE_RESULT_ENTRY_KIND, data: { ...RECEIPT_DATA } },
	]) as never;
	assert.deepEqual(await findDelegateReceipt(malformedThenValid, BACKGROUND_CONTEXT as never, { runId: "run-t1" }), RECEIPT_DATA, "a numeric-answer payload is skipped in favour of the valid receipt");
	const deep = receiptApiLike([...Array.from({ length: 150 }, () => ({ kind: "noise", data: {} })), { kind: DELEGATE_RESULT_ENTRY_KIND, data: { ...RECEIPT_DATA } }]) as never;
	assert.deepEqual(await findDelegateReceipt(deep, BACKGROUND_CONTEXT as never, { runId: "run-t1" }), RECEIPT_DATA, "a receipt beyond the first 100 entries is still found");
});

test("DELEGATE-FOLD DF2: delegate_wait falls back to the receipt when the anchor scan misses", async () => {
	const bundle = createDelegateTools();
	const api = receiptApiLike([{ kind: DELEGATE_RESULT_ENTRY_KIND, data: { ...RECEIPT_DATA } }]) as never;
	const result = await bundle.waitTool.execute({ runId: "run-t1" }, api, BACKGROUND_CONTEXT as never) as { output: { text: string }[]; isError?: boolean; structuredOutput?: { status?: string } };
	assert.equal(result.isError, false, "a receipt-backed wait is a finished result, not an error");
	assert.equal(result.output[0]?.text, "RECEIPT-ANSWER", "the wait returns the receipt's answer");
	assert.equal(result.structuredOutput?.status, "done", "structured output carries the finished status");
});

test("DELEGATE-FOLD DF2: requestDelegateCancel falls back to the receipt as finished, never not_found", async () => {
	const apiLike = receiptApiLike([{ kind: DELEGATE_RESULT_ENTRY_KIND, data: { ...RECEIPT_DATA } }]) as never;
	const outcome = await requestDelegateCancel(apiLike, BACKGROUND_CONTEXT as never, { conversationId: "4242" });
	assert.equal(outcome.outcome, "finished", "a receipt means the run already finished");
	if (outcome.outcome === "finished") {
		assert.equal(outcome.status, "done");
		assert.equal(outcome.result.answer, "RECEIPT-ANSWER");
	}
});

test("DELEGATE-FOLD DF2: a background finish writes a data-only receipt entry to the parent conversation", async () => {
	const childIds: string[] = [];
	const h = await setup({ onChildCreated: (childId) => childIds.push(childId) });
	const parentId = (h.conv as unknown as { id: unknown }).id;
	const router = async (ctx: unknown) => {
		const s = JSON.stringify(ctx);
		if (s.includes("You are a subagent")) { await new Promise((r) => setTimeout(r, 200)); return fauxAssistantMessage("BG-RECEIPT-ANSWER"); }
		if (s.includes("[Background subagent")) return fauxAssistantMessage("PARENT-GOT-REPORT");
		if (s.includes("Background delegate researcher started")) return fauxAssistantMessage("PARENT-CONTINUED");
		return fauxAssistantMessage([fauxToolCall(DELEGATE_TOOL_NAME, { agent: "researcher", task: "bg receipt check", background: true }, { id: "t1" })], { stopReason: "toolUse" });
	};
	h.faux.setResponses([router, router, router, router, router, router]);
	await h.send("delegate in the background");
	const t = await h.transcript("PARENT-GOT-REPORT");
	assert.ok(t.includes("PARENT-GOT-REPORT"), "the reporter still delivered the report; tail: " + t.slice(-1200));
	const page = await h.conv.commit(async (tx: never) => (tx as unknown as { scanEntries: (q: unknown, n: number) => Promise<{ items: { kind: string; data?: { runId?: string; answer?: string; status?: string }; model?: unknown }[] }> }).scanEntries({ conversationId: parentId, order: "descending" }, 100), BACKGROUND_CONTEXT as never) as { items: { kind: string; data?: { runId?: string; answer?: string; status?: string }; model?: unknown }[] };
	const receipt = page.items.find((e) => e.kind === DELEGATE_RESULT_ENTRY_KIND);
	assert.ok(receipt, "a delegate.result receipt entry exists in the parent conversation");
	assert.equal(receipt.data?.runId, "run-t1");
	assert.equal(receipt.data?.status, "done");
	assert.equal(receipt.data?.answer, "BG-RECEIPT-ANSWER");
	assert.equal(receipt.model, undefined, "the receipt is data-only: no model payload, so folds cannot hide it");
	const adapter = { conversationId: parentId, commit: (change: never, ctx: unknown) => h.conv.commit(change, ctx as never) };
	assert.equal((await findDelegateReceipt(adapter as never, BACKGROUND_CONTEXT as never, { runId: "run-t1" }))?.answer, "BG-RECEIPT-ANSWER", "the real receipt is findable by runId through the fallback scan");
	assert.equal((await findDelegateReceipt(adapter as never, BACKGROUND_CONTEXT as never, { conversationId: childIds[0] }))?.runId, "run-t1", "and by child chat id");
});

test("DELEGATE-FOLD DF2/D3: whitespace-only and empty answers read as empty in report and wait text", () => {
	const base = { runId: "run-t1", agent: "researcher", status: "done", conversationId: 4242 };
	assert.ok(delegateReportText({ ...base, answer: "  \n\t " }).includes("(it returned an empty answer)"), "whitespace-only answer gets the empty fallback in the parent report");
	assert.ok(delegateReportText({ ...base, answer: "" }).includes("(it returned an empty answer)"), "empty answer gets the empty fallback in the parent report");
	assert.equal(delegateWaitText({ ...base, answer: "  \n " }), "(delegate researcher returned an empty answer)", "whitespace-only answer gets the empty fallback in delegate_wait");
	assert.equal(delegateWaitText({ ...base, answer: " real answer " }), " real answer ", "a real answer is returned verbatim");
});

test("FG-TRIM: foregroundDelegateText trim-checks like report/wait (unit pin for the whitespace branch)", () => {
	assert.equal(foregroundDelegateText("  \n\t  ", "researcher"), "(delegate researcher returned an empty answer)", "whitespace-only gets the empty fallback");
	assert.equal(foregroundDelegateText("", "researcher"), "(delegate researcher returned an empty answer)", "empty gets the empty fallback");
	assert.equal(foregroundDelegateText(" real answer ", "researcher"), " real answer ", "a real answer is returned verbatim");
});

test("FG-TRIM: a foreground child with a whitespace-only answer reads as empty to the parent", async () => {
	const h = await setup({});
	h.faux.setResponses([
		h.delegate("researcher", "investigate quietly", "t1"),
		h.say("  \n\t  "),
		h.say("PARENT-DONE"),
	]);
	await h.send("delegate please");
	const t = await h.transcript("PARENT-DONE");
	assert.ok(t.includes("PARENT-DONE"), "parent finished; tail: " + t.slice(-1200));
	assert.ok(t.includes("(delegate researcher returned an empty answer)"), "whitespace-only foreground answer gets the empty fallback like report/wait");
});

test("delegate_continue: same child chat continues with a fresh chunk, capped at 2 continuations", async () => {
	let childId = "";
	const h = await setup({
		onChildCreated: (id) => {
			childId = id;
		},
	});
	// The child id is only known after the first spawn, so continue calls are built at request time.
	const continueCall = (id: string) => () =>
		fauxAssistantMessage([fauxToolCall(DELEGATE_CONTINUE_TOOL_NAME, { conversationId: childId, task: "continue with the remaining work" }, { id })], { stopReason: "toolUse" });
	h.faux.setResponses([
		h.delegate("researcher", "investigate the thing", "t1"),
		h.say("INTERIM-REPORT NEEDS-MORE: the last mile remains"),
		continueCall("c1"),
		h.say("INTERIM2 NEEDS-MORE: still one step left"),
		continueCall("c2"),
		h.say("FINAL-ANSWER-TEXT"),
		continueCall("c3"),
		h.say("PARENT-DONE"),
	]);
	await h.send("go");
	const out = await h.transcript("PARENT-DONE");
	assert.ok(out.includes("FINAL-ANSWER-TEXT"), "the continuation's answer reaches the parent");
	assert.ok(out.includes("already used its 2 continuations"), "a third continuation is refused at the cap");
	const rec = h.budgets.get(childId);
	assert.equal(rec?.continuations, 2);
	assert.equal(rec?.maxTurns, 25, "continuation sends the chunk budget, not the spawn budget");
	assert.equal(rec?.agent, "researcher");
	assert.equal(h.budgets.size, 1, "same child chat throughout — no fresh subagent spawned per continuation");
});

test("delegate_continue: refuses a child with no budget record before any state write", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.tool(DELEGATE_CONTINUE_TOOL_NAME, { conversationId: "999", task: "keep going" }, "x1"),
		h.say("PARENT-DONE"),
	]);
	await h.send("go");
	const out = await h.transcript("PARENT-DONE");
	assert.ok(out.includes("No delegate budget record for child chat 999"), "missing-record refusal reaches the parent verbatim");
	assert.equal(h.budgets.size, 0, "no budget record was created by the refused call");
});
