// Provider-request logging (src/extensions/provider-request-log/extension.ts): the built
// request body's shape is summarised per chat, logged on change (and always on anomalies),
// and the payload is never altered. See docs/bugs/harness-tool-choice-stop.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
	PROVIDER_REQUEST_LOG_EXTENSION,
	makeProviderRequestLogHandler,
	providerRequestLogExtension,
	summarizeProviderRequest,
} from "../src/extensions/provider-request-log/extension.ts";

const anthropic = { id: "claude-test", api: "anthropic-messages" };

test("summarizeProviderRequest reads a full Anthropic body (tools, no tool_choice)", () => {
	assert.deepEqual(
		summarizeProviderRequest(anthropic, {
			system: "sys",
			messages: [{ role: "user", content: "hi" }],
			tools: [{ name: "read" }, { name: "bash" }],
		}),
		{ api: "anthropic-messages", model: "claude-test", mode: "full", toolCount: 2, toolNames: ["read", "bash"], toolChoice: "absent" },
	);
});

test("summarizeProviderRequest names thread markers and OpenAI-style tools", () => {
	assert.equal(
		summarizeProviderRequest(anthropic, { messages: [], thread: { type: "continue", previous_message_id: "msg_1" } }).mode,
		"thread-continue",
	);
	assert.deepEqual(
		summarizeProviderRequest({ id: "gpt-test", api: "openai-completions" }, {
			messages: [{ role: "system", content: "s" }],
			tools: [{ type: "function", function: { name: "search" } }],
			tool_choice: { type: "function", function: { name: "search" } },
		}),
		{ api: "openai-completions", model: "gpt-test", mode: "full", toolCount: 1, toolNames: ["search"], toolChoice: "function:search" },
	);
});

test("summarizeProviderRequest surfaces tool_choice forms and tolerates odd payloads", () => {
	assert.equal(summarizeProviderRequest(anthropic, { tools: [], tool_choice: "none" }).toolChoice, "none");
	assert.equal(summarizeProviderRequest(anthropic, { tools: [], tool_choice: { type: "tool", name: "bash" } }).toolChoice, "tool:bash");
	assert.equal(summarizeProviderRequest(anthropic, { tools: [{ name: "read" }], tool_choice: "auto" }).toolChoice, "auto");
	assert.deepEqual(summarizeProviderRequest(undefined, "raw-body"), {
		api: "unknown",
		model: "unknown",
		mode: "opaque",
		toolCount: null,
		toolNames: [],
		toolChoice: "absent",
	});
	assert.equal(summarizeProviderRequest(anthropic, { tools: [] }).mode, "no-tools");
});

test("handler logs on signature change per chat, always on anomalies, and never touches the payload", () => {
	const lines: string[] = [];
	const handler = makeProviderRequestLogHandler((l) => lines.push(l));
	const api = { conversationId: 42 };
	const payload = { system: "s", tools: [{ name: "read" }] };
	const req = { model: anthropic, payload };
	const snapshot = JSON.stringify(payload);

	assert.equal(handler(req as never, api as never), undefined, "hook returns no replacement");
	assert.equal(JSON.stringify(payload), snapshot, "payload is untouched");
	assert.equal(lines.length, 1);
	assert.match(lines[0], /^provider-request chat=42 api=anthropic-messages model=claude-test mode=full tools=1 toolChoice=absent names=read$/);

	handler(req as never, api as never);
	assert.equal(lines.length, 1, "identical repeat request is deduped");

	handler({ model: anthropic, payload: { system: "s", tools: [{ name: "read" }, { name: "bash" }] } } as never, api as never);
	assert.equal(lines.length, 2, "tool loadout change logs");
	assert.match(lines[1], /tools=2 .*names=read,bash$/);

	handler({ model: anthropic, payload } as never, { conversationId: 43 } as never);
	assert.equal(lines.length, 3, "another chat logs its own first line");
	assert.match(lines[2], /chat=43 /);

	const emptyReq = { model: anthropic, payload: { system: "s", tools: [] } };
	handler(emptyReq as never, api as never);
	handler(emptyReq as never, api as never);
	assert.equal(lines.length, 5, "an empty tool list is an anomaly: logged every time");
	assert.match(lines[3], /mode=no-tools tools=0 /);

	handler({ model: anthropic, payload: { system: "s", tools: [{ name: "read" }], tool_choice: { type: "tool", name: "read" } } } as never, api as never);
	assert.equal(lines.length, 6, "a present tool_choice is an anomaly: logged");
	assert.match(lines[5], /toolChoice=tool:read /);
});

test("handler logs explicit tool_choice=none, absent-tools repeats, and odd tool entries", () => {
	const lines: string[] = [];
	const handler = makeProviderRequestLogHandler((l) => lines.push(l));
	const api = { conversationId: 9 };
	const noneReq = { model: anthropic, payload: { tools: [{ name: "read" }], tool_choice: "none" } };
	handler(noneReq as never, api as never);
	handler(noneReq as never, api as never);
	assert.equal(lines.length, 2, "explicit tool_choice=none is present, hence an anomaly: logged every time");
	assert.match(lines[0], /mode=full tools=1 toolChoice=none names=read$/);

	const noTools = { model: anthropic, payload: { system: "s" } };
	handler(noTools as never, api as never);
	handler(noTools as never, api as never);
	assert.equal(lines.length, 4, "absent tools outside a thread marker logs every time");
	assert.match(lines[2], /mode=no-tools tools=absent toolChoice=absent/);

	handler({ model: anthropic, payload: { tools: [null, 42, { name: "x" }] } } as never, api as never);
	assert.match(lines[4] ?? "", /tools=3 .*names=\?,\?,x$/, "odd tool entries summarise safely");

	const threadReq = { model: anthropic, payload: { messages: [], thread: { type: "continue" } } };
	handler(threadReq as never, api as never);
	const afterThread = lines.length;
	handler(threadReq as never, api as never);
	assert.equal(lines.length, afterThread, "thread-marker payloads dedupe on signature (defensive branch)");
});

test("handler tolerates a missing conversation id", () => {
	const lines: string[] = [];
	const handler = makeProviderRequestLogHandler((l) => lines.push(l));
	handler({ model: anthropic, payload: { tools: [{ name: "read" }] } } as never, {} as never);
	assert.match(lines[0] ?? "", /chat=unknown /);
});

test("the extension registers a beforeProviderRequest hook under its name", () => {
	const ext = providerRequestLogExtension();
	assert.equal(ext.name, PROVIDER_REQUEST_LOG_EXTENSION);
	const handlers = (ext.hooks?.[0]?.handlers ?? {}) as Record<string, unknown>;
	assert.equal(typeof handlers.beforeProviderRequest, "function");
});
