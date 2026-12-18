// Fork per-chat settings (PLAN fork-per-chat-settings F2, bug
// docs/bugs/fork-drops-per-chat-settings.md): a fork is a branch of the same chat, so it
// inherits every per-chat configuration row (reviews/thinking/keepGoing/billionContext/
// delegates + codemodeNarrowed marker), copied raw so a parent with no row writes no row
// on the fork and no object is aliased. explicitStops (transient parent-run marker) is
// deliberately not copied. Store-level pins use the chat-state.test.ts makeStore fixture;
// the handler pin uses fake ctx/socket over a real temp backend (ws-handler-replies pattern).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppContext } from "../src/app-context.ts";
import { ChatStateStore } from "../src/chats/chat-state.ts";
import { ChatModelSettings } from "../src/chats/chat-model.ts";
import { ThinkingSettings } from "../src/chats/thinking.ts";
import { ReviewSettings } from "../src/agent/review.ts";
import { KeepGoingSettings } from "../src/agent/keep-going-hook.ts";
import { BillionContextSettings } from "../src/extensions/billion-context/settings.ts";
import { DelegateSettings } from "../src/extensions/delegate/settings.ts";
import { ExplicitStopSettings } from "../src/chats/explicit-stop.ts";
import { CodemodeNarrowedSettings } from "../src/chats/codemode-narrowed.ts";
import { closeSharedChatStateBackend, sharedChatStateBackend } from "../src/chats/chat-state-shared.ts";
import type { ChatStateBackend } from "../src/chats/chat-state-db.ts";
import { handleFork } from "../src/ws/handlers-chat.ts";
import type { WsSession } from "../src/ws/session.ts";

function makeStore(dir: string) {
	const backend = sharedChatStateBackend(dir);
	const chatModels = new ChatModelSettings(dir, backend);
	const thinking = new ThinkingSettings(dir, backend);
	const reviews = new ReviewSettings(dir, backend);
	const keepGoing = new KeepGoingSettings(dir, backend);
	const billionContext = new BillionContextSettings(dir, backend);
	const delegates = new DelegateSettings(dir, backend);
	const explicitStops = new ExplicitStopSettings(dir, backend);
	const codemodeNarrowed = new CodemodeNarrowedSettings(dir, backend);
	const chatState = new ChatStateStore(chatModels, thinking, reviews, keepGoing, billionContext, delegates, explicitStops, codemodeNarrowed, backend);
	return { chatModels, thinking, reviews, keepGoing, billionContext, delegates, explicitStops, codemodeNarrowed, backend, chatState };
}

const COPIED_KINDS = ["reviews", "thinking", "keepGoing", "billionContext", "delegates", "codemodeNarrowed"] as const;

function seedParent(s: ReturnType<typeof makeStore>, id: number): void {
	s.reviews.update(id, { on: true, reviewerModel: "claude-haiku-5-5", reviewerProvider: "anthropic" });
	s.thinking.update(id, "high");
	s.keepGoing.update(id, { on: true, maxContinues: 7 });
	s.billionContext.update(id, false);
	s.billionContext.updateProtection(id, { protectedTools: ["browser"], turnAligned: true, compressKeepRecent: 5 });
	s.delegates.update(id, false);
	s.codemodeNarrowed.set(id);
	s.explicitStops.set(String(id));
}

test("fork copy: every per-chat config row lands on the fork raw-equal to the parent's", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-fork-settings-"));
	const s = makeStore(dir);
	try {
		seedParent(s, 1);
		s.chatState.copyForkSettings(1, 2);
		for (const kind of COPIED_KINDS) {
			assert.deepEqual(s.backend.loadKind(kind).get("2"), s.backend.loadKind(kind).get("1"), `${kind} row copied raw`);
		}
		// Class-API reads on the fork see the parent's values, not defaults.
		assert.deepEqual(s.reviews.get(2), { on: true, reviewerModel: "claude-haiku-5-5", reviewerProvider: "anthropic" });
		assert.equal(s.thinking.get(2), "high");
		assert.deepEqual(s.keepGoing.get(2), { on: true, maxContinues: 7 });
		assert.deepEqual(s.billionContext.configFor(2), { on: false, protectedTools: ["browser"], compressKeepRecent: 5, turnAligned: true });
		assert.equal(s.delegates.isOn(2), false);
		assert.equal(s.codemodeNarrowed.isNarrowed(2), true);
		// The transient parent-run stop marker is NOT a setting: it stays with the parent.
		assert.equal(s.explicitStops.isStopped(1), true);
		assert.equal(s.explicitStops.isStopped(2), false);
		assert.equal(s.backend.loadKind("explicitStops").has("2"), false);
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("fork copy: mutating the fork's values does not mutate the parent (no aliasing)", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-fork-alias-"));
	const s = makeStore(dir);
	try {
		seedParent(s, 1);
		s.chatState.copyForkSettings(1, 2);
		s.billionContext.updateProtection(2, { protectedTools: ["other"] });
		s.reviews.update(2, { on: false });
		s.keepGoing.update(2, { maxContinues: 99 });
		assert.deepEqual(s.billionContext.configFor(1).protectedTools, ["browser"]);
		assert.equal(s.reviews.get(1).on, true);
		assert.equal(s.keepGoing.get(1).maxContinues, 7);
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("fork copy: a parent with no rows writes no rows on the fork (globals still apply, no spurious writes)", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-fork-empty-"));
	const s = makeStore(dir);
	try {
		s.chatState.copyForkSettings(3, 4);
		for (const kind of COPIED_KINDS) {
			assert.equal(s.backend.loadKind(kind).has("4"), false, `no ${kind} row materialized for the fork`);
		}
		assert.equal(s.thinking.get(4), null, "unset thinking still means inherit");
		assert.equal(s.codemodeNarrowed.isNarrowed(4), false);
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("fork copy: mixed presence copies only the kinds the parent actually has", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-fork-mixed-"));
	const s = makeStore(dir);
	try {
		s.thinking.update(5, "low");
		s.delegates.update(5, false);
		s.chatState.copyForkSettings(5, 6);
		assert.equal(s.backend.loadKind("thinking").get("6")?.level, "low");
		assert.deepEqual(s.backend.loadKind("delegates").get("6"), { on: false });
		for (const kind of ["reviews", "keepGoing", "billionContext", "codemodeNarrowed"] as const) {
			assert.equal(s.backend.loadKind(kind).has("6"), false, `no ${kind} row when the parent has none`);
		}
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("fork copy: mutating a raw loaded row cannot alias into stored parent or fork rows", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-fork-rawalias-"));
	const s = makeStore(dir);
	try {
		seedParent(s, 1);
		s.chatState.copyForkSettings(1, 2);
		// loadKind hands out clones: scribbling on the returned object (incl. the nested
		// protectedTools array) must touch neither the parent's nor the fork's stored row.
		const raw = s.backend.loadKind("billionContext").get("1") as { protectedTools: string[] };
		raw.protectedTools.push("injected");
		assert.deepEqual(s.billionContext.configFor(1).protectedTools, ["browser"]);
		assert.deepEqual(s.billionContext.configFor(2).protectedTools, ["browser"]);
	} finally {
		closeSharedChatStateBackend(dir);
	}
});

test("fork copy: a backend failure is fail-open (logged, never thrown — the fork already exists)", () => {
	const broken = {
		loadKind: () => new Map([["1", { on: true }]]),
		put: () => {
			throw new Error("disk full");
		},
		replaceKind: () => {},
		deleteChat: () => {},
		getMeta: () => undefined,
		setMeta: () => {},
		transaction: (fn: () => unknown) => fn(),
		close: () => {},
	} as unknown as ChatStateBackend;
	const dir = mkdtempSync(join(tmpdir(), "pdw-fork-broken-"));
	const s = makeStore(dir);
	const chatState = new ChatStateStore(s.chatModels, s.thinking, s.reviews, s.keepGoing, s.billionContext, s.delegates, s.explicitStops, s.codemodeNarrowed, broken);
	const lines: string[] = [];
	const original = console.error;
	console.error = (...args: unknown[]) => lines.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
	try {
		assert.doesNotThrow(() => chatState.copyForkSettings(1, 2));
	} finally {
		console.error = original;
		closeSharedChatStateBackend(dir);
	}
	assert.ok(lines.some((l) => l.includes("chat state fork copy failed") && l.includes("disk full")), "failure is logged loudly");
});

test("handleFork: the fork inherits parent per-chat settings before applyChat, beside instructions/model/folder", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-fork-handler-"));
	const s = makeStore(dir);
	try {
		seedParent(s, 7);
		s.chatModels.update(7, { provider: "anthropic", modelId: "claude-haiku-5-5" });
		const indexed: unknown[] = [];
		const applied: { thinkingAtApply: string | null; narrowedAtApply: boolean }[] = [];
		const sent: unknown[] = [];
		const ctx = {
			config: { dataDir: dir },
			backend: s.backend,
			conversationIndex: { add: (rec: unknown) => indexed.push(rec) },
			titles: { "7": "My chat" } as Record<string, string>,
			chatInstructions: { "7": "be terse" } as Record<string, string>,
			chatModels: s.chatModels,
			chatState: s.chatState,
			chatFolders: { "7": "work" } as Record<string, string>,
		} as unknown as AppContext;
		const socket = {
			active: { id: 7, fork: async () => ({ id: 9 }) },
			folderOf: () => "work",
			stampActivity: () => {},
			applyChat: async () => {
				applied.push({ thinkingAtApply: s.thinking.get(9), narrowedAtApply: s.codemodeNarrowed.isNarrowed(9) });
			},
			openChat: async () => {},
			chatList: async () => ({ type: "chats" }),
			send: (payload: unknown) => sent.push(payload),
		} as unknown as WsSession;
		await handleFork(ctx, socket, { type: "chat.fork", entryId: 42 });
		// Index/title/instructions/model/folder behaviour unchanged from before F2.
		assert.deepEqual(indexed, [{ id: 9, parentId: 7, taskOwned: false }]);
		assert.equal((ctx as unknown as { titles: Record<string, string> }).titles["9"], "Branch of My chat");
		assert.equal(s.backend.loadKind("chatInstructions").get("9"), "be terse");
		assert.deepEqual(s.chatModels.get(9), { provider: "anthropic", modelId: "claude-haiku-5-5" });
		assert.equal(s.backend.loadKind("chatFolders").get("9"), "work");
		// New in F2: per-chat config rows copied raw, and the copy lands before applyChat
		// reads the fork's own values (applyChat is what reapplies settings on the fork).
		for (const kind of COPIED_KINDS) {
			assert.deepEqual(s.backend.loadKind(kind).get("9"), s.backend.loadKind(kind).get("7"), `${kind} copied by handleFork`);
		}
		assert.equal(s.backend.loadKind("explicitStops").has("9"), false, "explicit stop marker not copied");
		assert.deepEqual(applied, [{ thinkingAtApply: "high", narrowedAtApply: true }], "copy is in place before applyChat(fork)");
		assert.equal(sent.length, 1);
	} finally {
		closeSharedChatStateBackend(dir);
	}
});
