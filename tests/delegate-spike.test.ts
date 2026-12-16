// D1 spike (docs/agents/PLAN.md "billion-context delegates port"): verify Pi Durable 1.9.0's README
// subagent pattern against the pinned build — a tool creates a task-owned child conversation in
// api.commit, removes its own extension from the child, submits, waits, and returns the answer.
// If this passes, D5 builds the real delegate tool on the same primitives.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configure, createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { obj, str } from "@earendil-works/pi-schema";

const EXT = "delegate-spike";

function offStub() {
	return defineExtension({ name: EXT, tools: [] });
}

function assistantText(model: unknown): string {
	const msgs = Array.isArray(model) ? model : [];
	for (const m of [...msgs].reverse()) {
		const content = (m as { content?: unknown })?.content;
		if (!Array.isArray(content)) continue;
		const text = content
			.filter((p) => (p as { type?: string })?.type === "text")
			.map((p) => (p as { text?: string }).text ?? "")
			.join("");
		if (text) return text;
	}
	return JSON.stringify(model ?? "");
}

const subagentTool = defineTool({
	name: "subagent_spike",
	description: "Delegate a task to a child conversation and return its answer (spike).",
	parameters: obj({ task: str() }),
	replay: "safe",
	async execute(args, api, context) {
		const child = await api.commit(async (tx) => {
			const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
			if (existing !== undefined) return existing.id;
			const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
			await configure(tx, created.id, { extensions: { remove: [offStub()] } });
			return created.id;
		}, context);
		await api.details({ conversationId: child }, context);
		const request = { type: "input", content: args.task, requestId: `subagent:${api.taskId}` } as const;
		const settled = await (await (await api.conversation(child, context))!.submit(request, context)).wait(context);
		let answer = JSON.stringify(settled);
		if (settled.status === "done" || settled.status === "unanswered") {
			answer = await api.commit(async (tx) => {
				const page = await tx.scanEntries({ conversationId: child, order: "descending" }, 20);
				for (const e of page.items) {
					const m = (e as { model?: unknown }).model;
					if (Array.isArray(m) && (m[0] as { role?: string })?.role === "assistant") return assistantText(m);
				}
				return JSON.stringify(settled);
			}, context);
		}
		return { output: [{ type: "text" as const, text: answer }], structuredOutput: { status: settled.status, conversationId: String(child) } };
	},
});

const spikeExtension = defineExtension({ name: EXT, tools: [subagentTool] });

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), "pdw-delegate-spike-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(spikeExtension);
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const model = faux.getModel();
	const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	const record = (answer: ReturnType<typeof fauxAssistantMessage>) => (_ctx: { messages: unknown[] }) => answer;
	const tool = (name: string, args: Record<string, unknown>, id: string) =>
		record(fauxAssistantMessage([fauxToolCall(name, args, { id })], { stopReason: "toolUse" }));
	const say = (text: string) => record(fauxAssistantMessage(text));
	const send = async (content: string) => {
		const s = await conv.submit({ type: "input", content }, BACKGROUND_CONTEXT);
		await s.wait(BACKGROUND_CONTEXT);
	};
	const transcript = async () => {
		const watch = await conv.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		await new Promise((r) => setTimeout(r, 100));
		const out = JSON.stringify(watch.value.entries);
		watch.stop?.();
		return out;
	};
	return { faux, harness, conv, tool, say, send, transcript };
}

test("D1 spike: task-owned child answers, parent tool result carries the answer, child conversation exists", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.tool("subagent_spike", { task: "say the secret word" }, "t1"),
		h.say("CHILD-ANSWER-TEXT"),
		h.say("PARENT-DONE"),
	]);
	await h.send("delegate please");
	const t = await h.transcript();
	assert.ok(t.includes("PARENT-DONE"), "parent finished after the delegate call");
	assert.ok(t.includes("CHILD-ANSWER-TEXT"), "child answer reached the parent as the tool result");
	assert.ok(t.includes("conversationId"), "tool details/structuredOutput carry the child conversation id for the UI");
});
