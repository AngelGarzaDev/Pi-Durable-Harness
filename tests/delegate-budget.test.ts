// DELEGATE-BUDGET: threshold budget reminders inside delegate children (request-time only, never
// stored) + the budget line every role prompt carries. Fake-hook pattern mirrors tests/bc-search-nudge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { budgetReminder, countSegmentRounds, delegateBudgetHooks, type DelegateBudgetRecord } from "../src/extensions/delegate/budget.ts";
import { DELEGATE_ROLE_SPECS, delegateBudgetPromptLine } from "../src/extensions/delegate/roles.ts";
import { runningSubagents } from "../src/extensions/delegate/tool.ts";

const user = (text: string) => ({ model: [{ role: "user", content: [{ type: "text", text }] }] });
const toolRound = (...ids: string[]) => ({
	model: [
		{
			role: "assistant",
			stopReason: "toolUse",
			content: ids.map((id) => ({ type: "toolCall", id, name: "read", arguments: {} })),
		},
	],
});
const say = (text: string) => ({ model: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text }] }] });

const record = (over: Partial<DelegateBudgetRecord> = {}): DelegateBudgetRecord => ({
	parentId: "1",
	agent: "researcher",
	startedAt: 0,
	deadline: 600_000,
	maxTurns: 50,
	continuations: 0,
	...over,
});

test("countSegmentRounds: one round per tool-call assistant message since the last real user message", () => {
	const entries = [
		toolRound("before"), // before any user input: still a round of the prior segment
		user("investigate the thing"),
		toolRound("a"),
		toolRound("b", "b2"), // parallel calls in one message = one round
		say("working"),
		user("[billion-context] Folded ranges in this context: …"), // injected note: no reset
		toolRound("c"),
		{ model: [{ role: "assistant", stopReason: "error", content: [{ type: "toolCall", id: "x", name: "read", arguments: {} }] }] },
	];
	assert.equal(countSegmentRounds(entries), 3);
	// A real continuation input resets the segment (delegate_continue submits a new user message).
	assert.equal(countSegmentRounds([...entries, user("the remaining work is X"), toolRound("d")]), 1);
});

test("budgetReminder bands at 50/80/90 on rounds-or-elapsed, with the NEEDS-MORE protocol at 90", () => {
	assert.equal(budgetReminder(record(), 24, 0), undefined, "below every band");
	assert.match(budgetReminder(record(), 25, 0)!.text, /Half your budget is used \(25\/50 tool rounds/);
	assert.match(budgetReminder(record(), 40, 0)!.text, /80% of your budget is used \(40\/50/);
	const top = budgetReminder(record(), 0, 540_000)!; // elapsed alone at 90%
	assert.match(top.text, /90% of your budget is used/);
	assert.match(top.text, /NEEDS-MORE:/);
	assert.match(top.text, /continue this same chat/);
});

function fakeApi(entries: unknown[], now: () => number) {
	return {
		conversationId: 7,
		now,
		entries: async () => ({ items: entries, next: undefined }),
	};
}

test("hook: no record = no reminder; bands fire once each per budget chunk", async () => {
	let rec: DelegateBudgetRecord | undefined = record();
	const [reg] = delegateBudgetHooks(() => rec);
	const handler = (reg.handlers.beforeRequest as (r: unknown, a: unknown, c: unknown) => Promise<unknown>);
	const rounds = (n: number) => [user("task"), ...Array.from({ length: n }, (_, i) => toolRound(`t${i}`))];
	const req = { messages: [{ role: "user", content: [{ type: "text", text: "task" }] }] };

	// No budget record (not a delegate child): inert even with rounds spent.
	rec = undefined;
	assert.equal(await handler(req, fakeApi(rounds(49), () => 0), {}), undefined);

	rec = record();
	assert.equal(await handler(req, fakeApi(rounds(10), () => 0), {}), undefined, "below 50%: nothing appended");
	const at50 = (await handler(req, fakeApi(rounds(25), () => 0), {})) as { messages: { content: { text: string }[] }[] };
	assert.equal(at50.messages.length, 2, "reminder appended at the end of the request copy");
	assert.match(at50.messages[1].content[0].text, /^\[delegate-budget\] Half your budget/);
	assert.equal(req.messages.length, 1, "request object itself untouched (reminder is request-only)");
	assert.equal(await handler(req, fakeApi(rounds(26), () => 0), {}), undefined, "same band does not repeat");
	const at80 = (await handler(req, fakeApi(rounds(40), () => 0), {})) as { messages: { content: { text: string }[] }[] };
	assert.match(at80.messages[1].content[0].text, /80% of your budget/);
	const at90 = (await handler(req, fakeApi(rounds(46), () => 300_000), {})) as { messages: { content: { text: string }[] }[] };
	assert.match(at90.messages[1].content[0].text, /NEEDS-MORE:/);

	// Continuation chunk: new startedAt + smaller maxTurns re-arms the bands.
	rec = record({ startedAt: 300_000, deadline: 600_000, maxTurns: 25, continuations: 1 });
	const again = (await handler(req, fakeApi([user("continue: X"), ...Array.from({ length: 20 }, (_, i) => toolRound(`u${i}`))], () => 300_000), {})) as {
		messages: { content: { text: string }[] }[];
	};
	assert.match(again.messages[1].content[0].text, /80% of your budget is used \(20\/25/, "new chunk announces its bands again");
});

test("degenerate budget records never divide by zero (deadline<=startedAt, maxTurns<=0 stay silent)", () => {
	assert.equal(budgetReminder(record({ startedAt: 1000, deadline: 1000, maxTurns: 0 }), 10, 5000), undefined);
	assert.equal(budgetReminder(record({ startedAt: 1000, deadline: 0, maxTurns: -3 }), 10, 5000), undefined);
});

test("runningSubagents surfaces a parked delegate_continue slot like a delegate slot", () => {
	const docs = {
		"pi.live": {
			tools: [
				{ name: "delegate_continue", status: "sleeping", taskId: 5, details: { conversationId: 9, agent: "oracle", task: "continue: X" } },
				{ name: "read", status: "running", taskId: 6, details: { conversationId: 9 } },
			],
		},
	};
	const running = runningSubagents(docs);
	assert.equal(running.length, 1);
	assert.equal(running[0].taskId, 5);
	assert.equal(running[0].task, "continue: X");
});

test("every role prompt carries its real budget numbers and the NEEDS-MORE protocol", () => {
	for (const spec of Object.values(DELEGATE_ROLE_SPECS)) {
		assert.ok(spec.prompt.includes(`${spec.maxTurns} tool rounds`), `${spec.role} names its round budget`);
		assert.ok(spec.prompt.includes("about 10 minutes"), `${spec.role} names the 10-minute budget`);
		assert.ok(spec.prompt.includes("NEEDS-MORE:"), `${spec.role} carries the interim protocol`);
		assert.ok(spec.prompt.includes(delegateBudgetPromptLine(spec.maxTurns)), `${spec.role} carries the shared budget line`);
	}
});
