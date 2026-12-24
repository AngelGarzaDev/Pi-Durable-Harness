// CONTEXT-ENFORCE: graduated context enforcement pure helpers (evaluateEnforcement state machine,
// fold-set tool filtering, enforcement note, attempts counting, enforce opt-out normalization).
import { test } from "node:test";
import assert from "node:assert/strict";
import { countFoldAttempts, enforcementNote, evaluateEnforcement, filterPayloadTools, filterToolsToFoldSet, toolNameOf, type EnforceState } from "../src/extensions/billion-context/nudge.ts";
import { ENFORCE_AT, ENFORCE_FREED_MIN, ENFORCE_GRACE_ATTEMPTS, ENFORCE_TARGET_AT } from "../src/extensions/billion-context/tools.ts";
import { FOLD_KIND } from "../src/extensions/billion-context/folds.ts";
import { normalizeBillionContextConfig } from "../src/extensions/billion-context/settings.ts";

const ev = (prev: EnforceState | undefined, ratio: number, extra: { anchored?: boolean; attempts?: number; entryCount?: number; disabled?: boolean } = {}) =>
	evaluateEnforcement(prev, { ratio, anchored: extra.anchored ?? true, attempts: extra.attempts ?? 0, entryCount: extra.entryCount ?? 100, disabled: extra.disabled ?? false });
const trig: EnforceState = { triggerRatio: 0.96, triggerEntryCount: 100, fallbackRequested: false, stopped: false };

test("constants: trigger/target/grace/freed policy", () => {
	assert.equal(ENFORCE_AT, 0.95);
	assert.equal(ENFORCE_TARGET_AT, 0.85);
	assert.equal(ENFORCE_GRACE_ATTEMPTS, 3);
	assert.ok(ENFORCE_AT - ENFORCE_TARGET_AT >= ENFORCE_FREED_MIN - 1e-9);
});

test("no trigger below the threshold or on an unanchored estimate", () => {
	assert.equal(ev(undefined, 0.94).restricted, false);
	const un = ev(undefined, 0.99, { anchored: false });
	assert.equal(un.restricted, false);
	assert.equal(un.next, undefined);
});

test("anchored trigger at >=95% creates restricted state at the current entry count", () => {
	const r = ev(undefined, 0.96, { entryCount: 100 });
	assert.equal(r.restricted, true);
	assert.equal(r.justTriggered, true);
	assert.deepEqual(r.next, trig);
});

test("hysteresis: still restricted above target, clears at target on anchored estimate only", () => {
	assert.equal(ev(trig, 0.9).restricted, true);
	const cleared = ev(trig, 0.85);
	assert.equal(cleared.cleared, true);
	assert.equal(cleared.restricted, false);
	assert.equal(cleared.next, undefined);
	assert.equal(ev(trig, 0.8, { anchored: false }).restricted, true);
	assert.equal(ev(trig, 0.8, { anchored: false, attempts: 1 }).cleared, true);
});

test("fallback requested once at the grace limit, stopped at twice it", () => {
	const f = ev(trig, 0.97, { attempts: 3 });
	assert.equal(f.triggerFallback, true);
	assert.equal(f.next?.fallbackRequested, true);
	const after = { ...trig, fallbackRequested: true };
	assert.equal(ev(after, 0.97, { attempts: 3 }).triggerFallback, false);
	const s = ev(after, 0.97, { attempts: 6 });
	assert.equal(s.stoppedNow, true);
	assert.equal(s.next?.stopped, true);
	assert.equal(s.restricted, true);
	assert.equal(ev({ ...after, stopped: true }, 0.97, { attempts: 7 }).stoppedNow, false);
});

test("enforce opt-out clears any state and never triggers", () => {
	const r = ev(trig, 0.99, { disabled: true });
	assert.equal(r.next, undefined);
	assert.equal(r.restricted, false);
	assert.equal(r.cleared, true);
	assert.equal(ev(undefined, 0.99, { disabled: true }).restricted, false);
});

test("countFoldAttempts counts compress toolCalls outcome-blind from the trigger index", () => {
	const call = (id: string, name = "compress") => ({ kind: "pi.message", model: [{ role: "assistant", content: [{ type: "toolCall", id, name }] }] });
	const entries = [call("a"), call("x", "bash"), call("b"), call("b"), { kind: FOLD_KIND, model: [] }] as never[];
	assert.equal(countFoldAttempts(entries, 0), 2);
	assert.equal(countFoldAttempts(entries, 2), 1);
	assert.equal(countFoldAttempts(entries, 5), 0);
});

test("filterToolsToFoldSet keeps only fold tools across provider shapes", () => {
	const tools = [{ name: "compress" }, { name: "bash" }, { function: { name: "search_context" } }, { function: { name: "read" } }, { name: "acp_status" }, null, "x", {}];
	const kept = filterToolsToFoldSet(tools) as Array<{ name?: string; function?: { name?: string } }>;
	assert.deepEqual(kept.map((t) => t.name ?? t.function?.name), ["compress", "search_context", "acp_status"]);
	assert.equal(toolNameOf({ name: "decompress" }), "decompress");
	assert.equal(toolNameOf(undefined), undefined);
});

test("enforcementNote carries the token shortfall, attempts and stopped wording", () => {
	const n = enforcementNote({ estTokens: 9600, limit: 10000, attempts: 1, stopped: false });
	assert.match(n, /851|8500/);
	assert.match(n, /1100/);
	assert.match(n, /Fold attempts used: 1/);
	assert.match(n, /before work stops/);
	const s = enforcementNote({ estTokens: 9900, limit: 10000, attempts: 6, stopped: true });
	assert.match(s, /WORK STOPPED/);
	assert.match(s, /1400/);
});

test("filterPayloadTools handles google wrappers and bedrock toolConfig shapes", () => {
	const google = filterPayloadTools({ tools: [{ functionDeclarations: [{ name: "compress" }, { name: "bash" }, { name: "decompress" }] }, { functionCall: "x" }] });
	assert.deepEqual(google.payload.tools[0].functionDeclarations.map((d: { name: string }) => d.name), ["compress", "decompress"]);
	assert.equal(google.droppedUnknown, 1);
	const bedrock = filterPayloadTools({ toolConfig: { tools: [{ toolSpec: { name: "acp_status" } }, { toolSpec: { name: "read" } }] } });
	assert.deepEqual(bedrock.payload.toolConfig.tools.map((t: { toolSpec: { name: string } }) => t.toolSpec.name), ["acp_status"]);
	const plain = filterPayloadTools({ tools: [{ name: "search_context" }, { function: { name: "edit" } }] });
	assert.equal(plain.payload.tools.length, 1);
});
test("normalizeBillionContextConfig reads the enforce opt-out", () => {
	assert.deepEqual(normalizeBillionContextConfig({ enforce: false }), { enforce: false });
	assert.deepEqual(normalizeBillionContextConfig({ enforce: true }), { enforce: true });
	assert.equal("enforce" in normalizeBillionContextConfig({ enforce: "no" }), false);
	assert.equal("enforce" in normalizeBillionContextConfig({}), false);
});
