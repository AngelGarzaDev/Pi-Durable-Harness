import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { scrubLoopText, billionContextHooks } from "../src/extensions/billion-context/nudge.ts";

const assistant = (content: any, ts: number) => ({ role: "assistant", content, timestamp: ts } as any);
const user = (text: string, ts: number) => ({ role: "user", content: [{ type: "text", text }], timestamp: ts } as any);
const result = (text: string, ts: number) => ({ role: "toolResult", toolCallId: "call_1", toolName: "codemode", content: [{ type: "text", text }], isError: false, timestamp: ts } as any);
const entriesFor = (messages: any[]) => messages.map((m, i) => ({ id: `e${i}`, kind: "x", model: [m] } as any));
const bareRefs = (from: number, count: number) => Array.from({ length: count }, (_, i) => `<acp ref="m${String(from + i).padStart(5, "0")}"/>`);

test("loop scrubber: a run of bare fake acp ref lines collapses to the first line plus a marker (view-only)", () => {
	const loopText = ["Checking the last link.", ...bareRefs(1915, 20), "Now the probe result."].join("\n");
	const messages = [assistant([{ type: "text", text: loopText }], 0)];
	const out: any[] = scrubLoopText(messages, entriesFor(messages)) as any[];
	const text: string = out[0].content[0].text;
	assert.match(text, /Loop scrubber: collapsed 19 repeated/);
	assert.equal(text.split("\n").filter((l) => /^<acp ref="m\d+"\/>$/.test(l)).length, 1, "only the first bare ref line survives");
	assert.doesNotMatch(text, /m01934/, "later fake refs are gone from the request view");
	assert.ok(text.startsWith("Checking the last link."), "prose before the run kept");
	assert.ok(text.endsWith("Now the probe result."), "prose after the run kept");
	assert.equal((messages[0] as any).content[0].text, loopText, "input not mutated (view-only; transcript keeps original)");
});

test("loop scrubber: below-threshold ref lines and ordinary prose are untouched", () => {
	const seven = ["intro", ...bareRefs(100, 7), "outro"].join("\n");
	const two = [`<acp ref="m00001"/>`, `<acp ref="m00002"/>`, "Ordinary reply."].join("\n");
	const messages = [assistant([{ type: "text", text: seven }], 0), assistant(two, 1)];
	const out: any[] = scrubLoopText(messages, entriesFor(messages)) as any[];
	assert.equal(out[0].content[0].text, seven, "7 bare ref lines stay (threshold is 8)");
	assert.equal(out[1].content, two, "normal 2-tag assistant prefix untouched");
});

test("loop scrubber: giant repeated digit-normalised lines collapse only in blocks over 12000 chars", () => {
	const variants = Array.from({ length: 40 }, (_, i) => `repeated value ${1000 + i} with identical wording`);
	const padding = "p".repeat(12500);
	const giant = [padding, ...variants].join("\n");
	const small = variants.join("\n");
	const messages = [assistant([{ type: "text", text: giant }], 0), assistant([{ type: "text", text: small }], 1)];
	const out: any[] = scrubLoopText(messages, entriesFor(messages)) as any[];
	const text: string = out[0].content[0].text;
	assert.match(text, /Loop scrubber: collapsed 39 repeated/);
	assert.equal(text.split("\n").filter((l) => l.startsWith("repeated value")).length, 1, "only first repeated variant survives");
	assert.equal(out[1].content[0].text, small, "same run in a small block untouched (12000-char gate)");
});

test("loop scrubber: user and toolResult messages untouched; changed blocks drop textSignature", () => {
	const loopText = bareRefs(200, 30).join("\n");
	const signed = { type: "text", text: loopText, textSignature: "sig-123" };
	const messages = [assistant([signed], 0), user(loopText, 1), result(loopText, 2)];
	const out: any[] = scrubLoopText(messages, entriesFor(messages)) as any[];
	assert.match(out[0].content[0].text, /Loop scrubber/);
	assert.equal(out[0].content[0].textSignature, undefined, "signature dropped when text changes");
	assert.equal(out[1], messages[1], "user message object untouched");
	assert.equal(out[2], messages[2], "toolResult object untouched");
});

test("loop scrubber hook wiring: a degenerated assistant entry reaches the provider collapsed", async () => {
	const [reg] = billionContextHooks(() => undefined) as any[];
	const beforeRequest = reg.handlers.beforeRequest;
	const loopText = ["Working on it.", ...bareRefs(500, 60)].join("\n");
	const leaked = { role: "assistant", content: [{ type: "text", text: loopText }], timestamp: 0 } as any;
	const entry = { id: "e0", kind: "x", model: [leaked] } as any;
	const api: any = { conversationId: 1, entries: async () => ({ items: [entry], next: undefined }) };
	const replaced: any = await beforeRequest({ messages: [leaked] }, api, {});
	assert.ok(replaced, "hook returns a replacement view");
	const sent: string = replaced.messages[0].content.map((b: any) => b.text ?? "").join("\n");
	assert.match(sent, /Loop scrubber: collapsed 59/);
	assert.ok(sent.split("\n").filter((l) => /^<acp ref="m\d+"\/>$/.test(l)).length <= 2, "provider sees at most the kept first ref line plus the harness tag, not sixty");
	assert.doesNotMatch(sent, /m00559/, "last fake ref of the run is gone from the provider view");
});

test("loop scrubber boundaries: exact thresholds collapse, one below does not", () => {
	const exact8 = bareRefs(700, 8).join("\n");
	const padding = "p".repeat(12500);
	const exact30 = [padding, ...Array.from({ length: 30 }, (_, i) => `repeated value ${2000 + i} with identical wording`)].join("\n");
	const under29 = [padding, ...Array.from({ length: 29 }, (_, i) => `repeated value ${3000 + i} with identical wording`)].join("\n");
	const messages = [
		assistant([{ type: "text", text: exact8 }], 0),
		assistant([{ type: "text", text: exact30 }], 1),
		assistant([{ type: "text", text: under29 }], 2),
		assistant(bareRefs(800, 12).join("\n"), 3),
	];
	const out: any[] = scrubLoopText(messages, entriesFor(messages)) as any[];
	assert.match(out[0].content[0].text, /Loop scrubber: collapsed 7 repeated/);
	assert.match(out[1].content[0].text, /Loop scrubber: collapsed 29 repeated/);
	assert.equal(out[2].content[0].text, under29, "29 repeats in a giant block stay (threshold is 30)");
	assert.match(out[3].content, /Loop scrubber: collapsed 11 repeated/, "string-content assistant collapses above threshold");
});

test("loop scrubber: fenced ref examples are untouched, runs after the fence still collapse", () => {
	const fencedText = ["```", ...bareRefs(900, 10), "```", "after the fence"].join("\n");
	const afterText = ["```", "example", "```", ...bareRefs(950, 10)].join("\n");
	const messages = [assistant([{ type: "text", text: fencedText }], 0), assistant([{ type: "text", text: afterText }], 1)];
	const out: any[] = scrubLoopText(messages, entriesFor(messages)) as any[];
	assert.equal(out[0].content[0].text, fencedText, "fenced example refs untouched");
	assert.match(out[1].content[0].text, /Loop scrubber: collapsed 9 repeated/, "run after closing fence collapses");
});

test("loop scrubber source pin: wired after scrubRawToolCallText and before elideLargeToolResults in beforeRequest", () => {
	const src = fs.readFileSync(new URL("../src/extensions/billion-context/nudge.ts", import.meta.url), "utf8");
	const rawAt = src.indexOf("scrubRawToolCallText(tagMessageRefs");
	const loopAt = src.indexOf("scrubLoopText(scrubRawToolCallText(");
	const elideAt = src.indexOf("elideLargeToolResults(scrubLoopText(");
	assert.ok(rawAt > 0, "existing scrubRawToolCallText wiring present");
	assert.ok(loopAt > 0 && rawAt > loopAt, "scrubLoopText wraps scrubRawToolCallText");
	assert.ok(elideAt > 0 && loopAt > elideAt, "elideLargeToolResults wraps scrubLoopText");
});
