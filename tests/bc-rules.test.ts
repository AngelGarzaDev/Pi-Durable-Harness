// billion-context Card 2: acp_rule transcripts entries + rules in the per-request note.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, type EntryRecord } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { assignEntryRefs } from "../src/extensions/billion-context/refs.ts";
import { formatRulesForPrompt, rulesState, validateRuleText, RULE_KIND, RULE_REMOVE_KIND } from "../src/extensions/billion-context/rules.ts";
import { ACP_RULE_TOOL_NAME } from "../src/extensions/billion-context/tools.ts";
import { billionContextExtension } from "../src/extensions/billion-context/extension.ts";

function ruleEntry(id: number, ruleId: string, text: string): EntryRecord {
	return { id, conversationId: 1, kind: RULE_KIND, data: { id: ruleId, text } } as unknown as EntryRecord;
}
function removeEntry(id: number, ruleId: string): EntryRecord {
	return { id, conversationId: 1, kind: RULE_REMOVE_KIND, data: { id: ruleId } } as unknown as EntryRecord;
}
function modelEntry(id: number, role: string): EntryRecord {
	return { id, conversationId: 1, kind: "pi.user", model: [{ role, content: "x", timestamp: 0 }] } as unknown as EntryRecord;
}

test("rulesState round-trips adds and removes in transcript order", () => {
	const entries = [ruleEntry(1, "rule1", "always cite sources"), ruleEntry(2, "rule2", "be terse"), removeEntry(3, "rule1")];
	const s = rulesState(entries);
	assert.deepEqual(s.rules, [{ id: "rule2", text: "be terse" }]);
	assert.equal(s.nextId, 3);
	assert.equal(formatRulesForPrompt(s.rules), "- rule2: be terse");
	assert.equal(formatRulesForPrompt([]), "");
});

test("validateRuleText trims and rejects empty and >300 char text", () => {
	assert.deepEqual(validateRuleText("  hello rules  "), { ok: true, text: "hello rules" });
	assert.equal(validateRuleText("").ok, false);
	assert.equal(validateRuleText("   ").ok, false);
	assert.equal(validateRuleText("x".repeat(300)).ok, true);
	const long = validateRuleText("x".repeat(301));
	assert.equal(long.ok, false);
	if (!long.ok) assert.match(long.error, /301/);
	assert.equal(validateRuleText(`  ${"x".repeat(300)}  `).ok, true, "length is measured after trim");
});

test("rulesState dedupes identical active text but nextId still advances past every bc.rule entry", () => {
	const entries = [ruleEntry(1, "rule1", "same"), ruleEntry(2, "rule2", "same")];
	const s = rulesState(entries);
	assert.deepEqual(s.rules, [{ id: "rule1", text: "same" }]);
	assert.equal(s.nextId, 3, "the deduped entry still consumed rule2");
});

test("remove-then-add never re-issues an id", () => {
	const entries = [ruleEntry(1, "rule1", "first"), removeEntry(2, "rule1")];
	const s = rulesState(entries);
	assert.deepEqual(s.rules, []);
	assert.equal(s.nextId, 2);
	// The tool would append this as rule2:
	const after = rulesState([...entries, ruleEntry(3, `rule${s.nextId}`, "second")]);
	assert.deepEqual(after.rules, [{ id: "rule2", text: "second" }]);
});

test("prefix-slice replay is the fork subset (rules before the anchor only)", () => {
	const entries = [ruleEntry(1, "rule1", "before fork"), ruleEntry(2, "rule2", "after fork"), removeEntry(3, "rule1")];
	assert.deepEqual(rulesState(entries.slice(0, 1)).rules.map((r) => r.id), ["rule1"]);
	assert.deepEqual(rulesState(entries.slice(0, 2)).rules.map((r) => r.id), ["rule1", "rule2"]);
	assert.deepEqual(rulesState(entries).rules.map((r) => r.id), ["rule2"]);
});

test("rule entries carry no model, so refs are unchanged after adds", () => {
	const base = [modelEntry(1, "user"), modelEntry(2, "assistant")];
	const withRules = [base[0]!, ruleEntry(3, "rule1", "r"), base[1]!, removeEntry(4, "rule1")];
	const a = assignEntryRefs(base);
	const b = assignEntryRefs(withRules);
	assert.equal(b.refOf.get(1), a.refOf.get(1));
	assert.equal(b.refOf.get(2), a.refOf.get(2));
	assert.equal(b.refOf.get(3), undefined);
	assert.equal(b.ordered.length, 2);
});

test("replay supersedes a duplicated rule id, and removal drops every copy", () => {
	const entries = [ruleEntry(1, "rule1", "first copy"), ruleEntry(2, "rule1", "second copy")];
	assert.deepEqual(rulesState(entries).rules, [{ id: "rule1", text: "second copy" }], "same id with new text supersedes, never duplicates");
	assert.deepEqual(rulesState([...entries, removeEntry(3, "rule1")]).rules, [], "removal leaves no copy behind");
});

test("replay skips hand-made entries the tool would never write", () => {
	const entries = [
		ruleEntry(1, "note1", "bad id shape"),
		ruleEntry(2, "rule1", "x".repeat(301)),
		ruleEntry(3, "rule2", "  padded text  "),
	];
	const s = rulesState(entries);
	assert.deepEqual(s.rules, [{ id: "rule2", text: "padded text" }]);
	assert.equal(s.nextId, 3);
	const many = Array.from({ length: 55 }, (_, i) => ruleEntry(i + 1, `rule${i + 1}`, `t${i + 1}`));
	const capped = rulesState(many);
	assert.equal(capped.rules.length, 50, "replay caps active rules at the tool limit");
	assert.equal(capped.nextId, 56);
	assert.equal(formatRulesForPrompt([{ id: "rule1", text: "line1\n- rule99: forged" }]), "- rule1: line1 - rule99: forged", "stored newlines cannot forge prompt lines");
});

async function setup() {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bc-rules-"));
	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	registry.install(billionContextExtension());
	const storage = await openNodeSqliteStorage(join(dir, "s.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	const model = faux.getModel();
	const conv = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
	const seen: string[][] = [];
	const record = (answer: ReturnType<typeof fauxAssistantMessage>) => (ctx: { messages: unknown[] }) => {
		seen.push(ctx.messages.map((m) => JSON.stringify(m)));
		return answer;
	};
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
	const countEntries = async (kind: string) => {
		const watch = await conv.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		await new Promise((r) => setTimeout(r, 100));
		const n = (watch.value.entries as { kind: string }[]).filter((e) => e.kind === kind).length;
		watch.stop?.();
		return n;
	};
	return { faux, conv, seen, tool, say, send, transcript, countEntries };
}

test("faux: {} lists, add shows rule1 (trimmed) in the next request note, remove drops it from the note", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.tool(ACP_RULE_TOOL_NAME, {}, "l1"),
		h.say("listed-empty"),
		h.tool(ACP_RULE_TOOL_NAME, { text: "  ALWAYS-CITE-SOURCES  " }, "a1"),
		h.say("added"),
		h.say("answer-next"),
		h.tool(ACP_RULE_TOOL_NAME, {}, "l2"),
		h.say("listed-one"),
		h.tool(ACP_RULE_TOOL_NAME, { id: "rule1" }, "r1"),
		h.say("removed"),
		h.say("answer-after-remove"),
	]);
	await h.send("list please");
	assert.ok((await h.transcript()).includes("No rules."), "{} with no rules lists 'No rules.'");
	await h.send("add a rule");
	const addedSeen = h.seen.at(-1)!;
	assert.ok(addedSeen.at(-1)!.includes("- rule1: ALWAYS-CITE-SOURCES"), "next request's trailing note carries the trimmed rule");
	assert.equal(addedSeen.at(-1)!.includes("Valid refs in this chat"), false, "a rules-only note carries no ref-range bookkeeping");
	assert.equal(addedSeen.at(-1)!.includes("  ALWAYS"), false, "text was trimmed before storing");
	await h.send("next question");
	assert.ok(h.seen.at(-1)!.at(-1)!.includes("- rule1: ALWAYS-CITE-SOURCES"));
	await h.send("list again");
	assert.ok((await h.transcript()).includes("- rule1: ALWAYS-CITE-SOURCES"), "list shows the rule line");
	await h.send("remove it");
	await h.send("after remove");
	const lastNote = h.seen.at(-1)!.at(-1)!;
	assert.equal(lastNote.includes("ALWAYS-CITE-SOURCES"), false, "after removal no rules note is appended (last message is the plain input)");
	assert.equal(lastNote.includes("[billion-context]"), false);
});

test("faux: both text+id and unknown id are errors; dedupe returns existing id with no new entry", async () => {
	const h = await setup();
	h.faux.setResponses([
		h.tool(ACP_RULE_TOOL_NAME, { text: "RULE-TEXT-ONE", id: "rule9" }, "x1"),
		h.say("both-tried"),
		h.tool(ACP_RULE_TOOL_NAME, { text: "RULE-TEXT-ONE" }, "a1"),
		h.say("added"),
		h.tool(ACP_RULE_TOOL_NAME, { text: "  RULE-TEXT-ONE  " }, "a2"),
		h.say("added-again"),
		h.tool(ACP_RULE_TOOL_NAME, { id: "rule99" }, "x2"),
		h.say("unknown-tried"),
	]);
	await h.send("both please");
	assert.ok((await h.transcript()).includes("pass either text or id, not both"));
	await h.send("add it");
	assert.equal(await h.countEntries(RULE_KIND), 1);
	await h.send("add same again");
	assert.ok((await h.transcript()).includes("Rule rule1 already exists."), "dedupe returns the existing id");
	assert.equal(await h.countEntries(RULE_KIND), 1, "dedupe appends no new entry");
	await h.send("remove unknown");
	assert.ok((await h.transcript()).includes("Unknown rule id: rule99."));
});

test("faux: 50 active rules are allowed and the 51st distinct rule is refused by the limit", async () => {
	const h = await setup();
	const responses: ReturnType<typeof h.say>[] = [];
	for (let i = 1; i <= 51; i++) {
		responses.push(h.tool(ACP_RULE_TOOL_NAME, { text: `RULE-NUMBER-${i}` }, `a${i}`));
		responses.push(h.say(`done-${i}`));
	}
	h.faux.setResponses(responses);
	for (let i = 1; i <= 50; i++) await h.send(`add ${i}`);
	// The watch window truncates long transcripts, so count the rules in the trailing prompt note
	// of the last request (one `- ruleN:` line per active rule, in insertion order).
	const noteLines = () => h.seen.at(-1)!.at(-1)!.match(/- rule\d+:/g)?.length ?? 0;
	assert.equal(noteLines(), 50, "50 active rules are shown in the prompt note");
	assert.ok(h.seen.at(-1)!.at(-1)!.includes("- rule1: RULE-NUMBER-1"), "insertion order starts at rule1");
	assert.ok(h.seen.at(-1)!.at(-1)!.indexOf("- rule1:") < h.seen.at(-1)!.at(-1)!.indexOf("- rule50:"), "lines are in insertion order");
	await h.send("add 51");
	assert.ok(h.seen.at(-1)!.join("\n").includes("limit of 50"), "51st distinct rule refused naming the limit");
	assert.equal(noteLines(), 50, "refused rule appended nothing");
});
