// BH1-narrow2 (2026-12-17): reply/effect mismatch pins for the src/ws handlers, exercised
// with fake ctx/session objects (no server boot), per the tests/ws-router.test.ts pattern.
// Wire truth these pins encode: public/ws-request.js settle() deletes the pending entry on
// the FIRST stamped reply, so a handler must send exactly one reply that matches what it
// actually did; public/api.js sendMsg is send-only, so a failure reply followed by a submit
// reads as "failed" for a delivered message. Save failures are forced by making the target
// JSON path a directory (the atomic write then throws on rename) or by a throwing fake backend.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppContext } from "../src/app-context.ts";
import { handleSubmit } from "../src/ws/handlers-chat.ts";
import { handlePortalHostAdd, handlePortalHostRemove, handlePortalKeygen, handlePortalTest, handleSecretsRemove, handleSecretsSet } from "../src/ws/handlers-secrets.ts";
import { handlePushAllowSet, handlePushDecide } from "../src/ws/handlers-interactions.ts";
import { handleWorkspaceConfig } from "../src/ws/handlers-folders.ts";
import { handleBillionContext, handleChatInstructions, handleChatModel, handleDelegates, handleKeepGoing, handleSettings, handleThinking } from "../src/ws/handlers-settings.ts";
import { handleScheduleAdd, handleScheduleDelete, handleScheduleRun, handleScheduleToggle } from "../src/ws/handlers-schedules.ts";
import { handleAudioUrl } from "../src/ws/handlers-system.ts";
import type { WsSession } from "../src/ws/session.ts";
import type { ServerMessage } from "../shared/protocol.ts";

function tempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

/** Captures console.error lines until restore() (publicError and loud logs go there). */
function captureConsoleError(): { lines: string[]; restore: () => void } {
	const lines: string[] = [];
	const original = console.error;
	console.error = (...args: unknown[]) => lines.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
	return { lines, restore: () => { console.error = original; } };
}

const refusal = (what: string): ServerMessage => ({ type: "result", ok: false, reauth: true, error: `Enter the app token again to ${what}.` });

const portalPayload = (): ServerMessage => ({
	type: "portal",
	configured: true,
	reauthed: true,
	keyPresent: true,
	fingerprint: "fp-1",
	publicKey: "ssh-ed25519 AAAA",
	hosts: [{ name: "h1", user: "u", host: "example.com", port: 22, fingerprint: "fp-1" }],
	connected: true,
});

const auditLines = (dataDir: string): Record<string, unknown>[] =>
	readFileSync(join(dataDir, "secrets-audit.log"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);

// --- Bug 1: chat.submit reports failure then submits anyway -----------------------------

test("ws-replies chat.submit: an AGENTS.md refresh error replies failure and does NOT submit", async () => {
	const sent: ServerMessage[] = [];
	let submitCalls = 0;
	let applyCalls = 0;
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-submit-") },
		folderRules: { refresh: async () => ({ changed: false, error: "runner unavailable" }) },
		explicitStops: { clear: () => assert.fail("a refused submit must not clear the stop marker") },
		watchTurnLimit: () => assert.fail("a refused submit must not reach watchTurnLimit"),
		titles: { "7": "My chat" },
	} as unknown as AppContext;
	const socket = {
		active: {
			id: 7,
			submit: async () => {
				submitCalls++;
				return 1;
			},
		},
		folderOf: () => "work",
		applyChat: async () => {
			applyCalls++;
		},
		chatList: async () => assert.fail("a refused submit must not send the chat list"),
		stampActivity: () => assert.fail("a refused submit must not stamp activity"),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleSubmit(ctx, socket, { type: "chat.submit", content: "hello" });
	assert.equal(submitCalls, 0, "the message is not submitted after the refresh error (clean retry, no duplicate)");
	assert.equal(applyCalls, 0, "a failed refresh reports changed:false and applies nothing");
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "runner unavailable" }], "exactly one failure reply, matching the not-sent effect");
});

test("ws-replies chat.submit: a clean refresh still submits and sends the chat list", async () => {
	const sent: ServerMessage[] = [];
	let submitCalls = 0;
	let applyCalls = 0;
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-submit-ok-") },
		folderRules: { refresh: async () => ({ changed: true }) },
		explicitStops: { clear: () => {} },
		watchTurnLimit: () => {},
		titles: { "7": "My chat" },
	} as unknown as AppContext;
	const socket = {
		active: {
			id: 7,
			submit: async () => {
				submitCalls++;
				return 1;
			},
		},
		folderOf: () => "work",
		applyChat: async () => {
			applyCalls++;
		},
		chatList: async () => ({ type: "chats", chats: [], granted: [], pinned: [], mainId: 7, attention: {} }),
		stampActivity: () => {},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleSubmit(ctx, socket, { type: "chat.submit", content: "hello" });
	assert.equal(submitCalls, 1, "the message is submitted once");
	assert.equal(applyCalls, 1, "changed rules are applied before submitting");
	assert.equal(sent.length, 1, "exactly one reply");
	assert.equal(sent[0].type, "chats", "the success reply is the chat list");
});

// --- Bug 2: portal host add/remove sends failure reply then success payload ------------

test("ws-replies portal.host-add: a live-register warning rides the single portal reply, not a failure result", async () => {
	const sent: ServerMessage[] = [];
	const audits: Record<string, unknown>[] = [];
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-portal-add-") },
		portalStore: {
			addHost: async () => ({ name: "h1", user: "u", host: "example.com", port: 22, fingerprint: "fp-1", warning: "register failed" }),
		},
		mcp: { refreshHosts: async () => {} },
	} as unknown as AppContext;
	const socket = {
		reauthed: () => true,
		refusal,
		auditPortal: (_dataDir: string, entry: Record<string, unknown>) => audits.push(entry),
		portalReply: async () => portalPayload(),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handlePortalHostAdd(ctx, socket, { type: "portal.host-add", scanId: "s1", name: "h1", user: "u", confirmFingerprint: "fp-1" });
	assert.equal(sent.length, 1, "exactly one reply is sent (the client settles on the first)");
	assert.equal(sent[0].type, "portal", "the one reply is the success payload reflecting the saved host");
	assert.match((sent[0] as { error?: string }).error ?? "", /Host "h1" saved, but the live portal did not register it: register failed\. It will be used after the portal restarts\./, "the warning text is carried on the portal payload");
	assert.equal(audits.length, 1, "the host-add audit still runs");
	assert.equal(audits[0].action, "host-add");
});

test("ws-replies portal.host-remove: a live-unregister warning rides the single portal reply", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-portal-remove-") },
		portalStore: { removeHost: async () => ({ warning: "unregister failed" }) },
		mcp: { refreshHosts: async () => {} },
	} as unknown as AppContext;
	const socket = {
		reauthed: () => true,
		refusal,
		auditPortal: () => {},
		portalReply: async () => portalPayload(),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handlePortalHostRemove(ctx, socket, { type: "portal.host-remove", name: "h1" });
	assert.equal(sent.length, 1, "exactly one reply is sent");
	assert.equal(sent[0].type, "portal", "the one reply is the success payload reflecting the removal");
	assert.match((sent[0] as { error?: string }).error ?? "", /Host removed, but the live portal did not unregister it: unregister failed\. It stops after the portal restarts\./);
});

test("ws-replies portal.host-add: a refreshHosts failure after the save still answers with the one portal reply", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-portal-refresh-") },
		portalStore: {
			addHost: async () => ({ name: "h1", user: "u", host: "example.com", port: 22, fingerprint: "fp-1" }),
		},
		mcp: {
			refreshHosts: async () => {
				throw new Error("ENOENT: cannot open '/data/mcp.json'");
			},
		},
	} as unknown as AppContext;
	const socket = {
		reauthed: () => true,
		refusal,
		auditPortal: () => {},
		portalReply: async () => portalPayload(),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handlePortalHostAdd(ctx, socket, { type: "portal.host-add", scanId: "s1", name: "h1", user: "u", confirmFingerprint: "fp-1" });
	assert.equal(sent.length, 1, "exactly one reply is sent even when the live refresh fails");
	assert.equal(sent[0].type, "portal", "the host was saved, so the reply is the success payload");
	const text = (sent[0] as { error?: string }).error ?? "";
	assert.match(text, /did not refresh/, "the refresh failure is reported as a warning on the success reply");
	assert.doesNotMatch(text, /\/data\/mcp\.json/, "no raw filesystem path leaks to the browser");
});

test("ws-replies portal.host-add: a clean add sends the portal payload unchanged", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-portal-clean-") },
		portalStore: {
			addHost: async () => ({ name: "h1", user: "u", host: "example.com", port: 22, fingerprint: "fp-1" }),
		},
		mcp: { refreshHosts: async () => {} },
	} as unknown as AppContext;
	const socket = {
		reauthed: () => true,
		refusal,
		auditPortal: () => {},
		portalReply: async () => portalPayload(),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handlePortalHostAdd(ctx, socket, { type: "portal.host-add", scanId: "s1", name: "h1", user: "u", confirmFingerprint: "fp-1" });
	assert.deepEqual(sent, [portalPayload()], "the success payload shape is unchanged when there is no warning");
});

test("ws-replies portal.host-add: an audit failure after the save does not flip the saved host to a failure reply", async () => {
	const sent: ServerMessage[] = [];
	let savedHost = false;
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-portal-audit-") },
		portalStore: {
			addHost: async () => {
				savedHost = true;
				return { name: "h1", user: "u", host: "example.com", port: 22, fingerprint: "fp-1" };
			},
		},
		mcp: { refreshHosts: async () => {} },
	} as unknown as AppContext;
	const socket = {
		reauthed: () => true,
		refusal,
		auditPortal: () => {
			throw new Error("disk full");
		},
		portalReply: async () => portalPayload(),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handlePortalHostAdd(ctx, socket, { type: "portal.host-add", scanId: "s1", name: "h1", user: "u", confirmFingerprint: "fp-1" });
	assert.equal(savedHost, true, "the host was saved before the audit ran");
	assert.equal(sent.length, 1, "exactly one reply is sent");
	assert.equal(sent[0].type, "portal", "an audit-append failure does not turn a saved host into a failure reply");
});

// --- Residual (a) parity: keygen/host-remove throwing audits (host-add pinned above) -----

test("ws-replies portal.keygen: an audit failure after keygen does not flip the saved key to a failure reply", async () => {
	const sent: ServerMessage[] = [];
	let made = false;
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-keygen-audit-") },
		portalStore: {
			keygen: async () => {
				made = true;
				return { fingerprint: "fp-1" };
			},
		},
		mcp: { refreshHosts: async () => {} },
	} as unknown as AppContext;
	const socket = {
		reauthed: () => true,
		refusal,
		auditPortal: () => {
			throw new Error("disk full");
		},
		portalReply: async () => portalPayload(),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handlePortalKeygen(ctx, socket, { type: "portal.keygen", replace: false });
	assert.equal(made, true, "the key was generated before the audit ran");
	assert.equal(sent.length, 1, "exactly one reply is sent");
	assert.equal(sent[0].type, "portal", "an audit-append failure does not turn a saved key into a failure reply");
});

test("ws-replies portal.host-remove: an audit failure after the removal does not flip it to a failure reply", async () => {
	const sent: ServerMessage[] = [];
	let removedHost = false;
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-hostremove-audit-") },
		portalStore: {
			removeHost: async () => {
				removedHost = true;
				return {};
			},
		},
		mcp: { refreshHosts: async () => {} },
	} as unknown as AppContext;
	const socket = {
		reauthed: () => true,
		refusal,
		auditPortal: () => {
			throw new Error("disk full");
		},
		portalReply: async () => portalPayload(),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handlePortalHostRemove(ctx, socket, { type: "portal.host-remove", name: "h1" });
	assert.equal(removedHost, true, "the host was removed before the audit ran");
	assert.equal(sent.length, 1, "exactly one reply is sent");
	assert.equal(sent[0].type, "portal", "an audit-append failure does not turn a removed host into a failure reply");
});

// --- Residual (b): push.allow-set audit failure after the save ----------------------------

test("ws-replies push.allow-set: an audit failure after the save still answers the stamped success", async () => {
	const sent: ServerMessage[] = [];
	const setCalls: [string, boolean][] = [];
	const broadcasts: [string, boolean][] = [];
	const dataDir = tempDir("pdw-reply-push-audit-");
	mkdirSync(join(dataDir, "secrets-audit.log")); // audit append now throws (EISDIR)
	const ctx = { config: { dataDir } } as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		effectiveFolderOf: () => "fold",
		reauthed: () => true,
		setFolderPushAllow: (folder: string, on: boolean) => setCalls.push([folder, on]),
		broadcastPushAllow: (folder: string, on: boolean) => broadcasts.push([folder, on]),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	const captured = captureConsoleError();
	try {
		await handlePushAllowSet(ctx, socket, { type: "push.allow-set", on: true });
	} finally {
		captured.restore();
	}
	assert.deepEqual(setCalls, [["fold", true]], "the setting was saved before the audit ran");
	assert.deepEqual(broadcasts, [["fold", true]], "other tabs still get the broadcast");
	assert.deepEqual(sent, [{ type: "result", ok: true, kind: "push" }], "exactly one stamped success reply, not a failure and not silence");
	assert.ok(captured.lines.some((l) => l.includes("push audit failed")), "the audit failure is logged loudly");
});

// Reviewer LOW-2 (WS residuals): the push.decide ok-path audit is the highest-value
// unpinned best-effort site — a throwing audit there must not flip a delivered grant.
test("ws-replies push.decide: an audit failure after delivery still answers the stamped success", async () => {
	const sent: ServerMessage[] = [];
	const setCalls: [string, boolean][] = [];
	const broadcasts: [string, boolean][] = [];
	let signalCalls = 0;
	const dataDir = tempDir("pdw-reply-push-decide-audit-");
	mkdirSync(join(dataDir, "secrets-audit.log")); // audit append now throws (EISDIR)
	const ctx = {
		config: { dataDir },
		harness: {
			signal: async () => {
				signalCalls++;
				return "delivered";
			},
		},
	} as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		currentDocs: () => ({
			"pi.live": {
				tools: [{
					name: "github_push",
					status: "sleeping",
					taskId: 41,
					details: { id: "push-1", branch: "agent/a-x", tip: "abc123", reason: "ship it", folder: "fold", directory: "" },
				}],
			},
		}),
		reauthed: () => true,
		effectiveFolderOf: () => "fold",
		setFolderPushAllow: (folder: string, on: boolean) => setCalls.push([folder, on]),
		broadcastPushAllow: (folder: string, on: boolean) => broadcasts.push([folder, on]),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	const captured = captureConsoleError();
	try {
		await handlePushDecide(ctx, socket, { type: "push.decide", taskId: 41, key: "push-1", approve: true, allowAlways: true });
	} finally {
		captured.restore();
	}
	assert.equal(signalCalls, 1, "the decision was delivered to the parked push");
	assert.deepEqual(setCalls, [["fold", true]], "the allow-always grant was saved before the audit ran");
	assert.deepEqual(broadcasts, [["fold", true]], "other tabs still get the broadcast");
	assert.deepEqual(sent, [{ type: "result", ok: true, kind: "push", taskId: 41, key: "push-1" }], "exactly one stamped success reply, not a router failure");
	assert.ok(captured.lines.some((l) => l.includes("push audit failed")), "the audit failure is logged loudly");
});

test("ws-replies push.decide: an audit failure on the refused path still sends the refusal", async () => {
	const sent: ServerMessage[] = [];
	let signalCalls = 0;
	const dataDir = tempDir("pdw-reply-push-decide-refused-");
	mkdirSync(join(dataDir, "secrets-audit.log")); // audit append now throws (EISDIR)
	const ctx = {
		config: { dataDir },
		harness: {
			signal: async () => {
				signalCalls++;
				return "delivered";
			},
		},
	} as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		currentDocs: () => ({
			"pi.live": {
				tools: [{
					name: "github_push",
					status: "sleeping",
					taskId: 41,
					details: { id: "push-1", branch: "agent/a-x", tip: "abc123", reason: "ship it", folder: "fold", directory: "" },
				}],
			},
		}),
		reauthed: () => false,
		effectiveFolderOf: () => assert.fail("a refused decide must not resolve the folder grant"),
		setFolderPushAllow: () => assert.fail("a refused decide must not save the grant"),
		broadcastPushAllow: () => assert.fail("a refused decide must not broadcast"),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	const captured = captureConsoleError();
	try {
		await handlePushDecide(ctx, socket, { type: "push.decide", taskId: 41, key: "push-1", approve: true, allowAlways: true });
	} finally {
		captured.restore();
	}
	assert.equal(signalCalls, 0, "the decision is never delivered without re-authentication");
	assert.deepEqual(sent, [{ type: "result", ok: false, kind: "push", taskId: 41, key: "push-1", error: "Enter the app token again to allow pushes always." }], "exactly one stamped refusal, not a router failure");
	assert.ok(captured.lines.some((l) => l.includes("push audit failed")), "the audit failure is logged loudly");
});

// Reviewer MEDIUM (WS residuals): handleWorkspaceConfig audited raw — its ok-path audit
// ran after saveWorkspaceConfigs and before the broadcast, so a throwing audit flipped
// a saved folder setting into a router failure and skipped the broadcast. Same class
// as push.allow-set; both sites (refused + ok) are best-effort now.
test("ws-replies workspace.set-config: an audit failure after the save still broadcasts and replies", async () => {
	const sent: ServerMessage[] = [];
	const broadcasts: [string, boolean][] = [];
	let applyCalls = 0;
	const dataDir = tempDir("pdw-reply-workspace-config-audit-");
	mkdirSync(join(dataDir, "secrets-audit.log")); // audit append now throws (EISDIR)
	const workspaceReply: ServerMessage = { type: "workspace", folder: "fold" } as ServerMessage;
	const ctx = {
		config: { dataDir },
		settings: { modelId: "big", contextLimit: 100000, maxTurns: 50 },
		models: { getModel: (_provider: string, id: string) => (id === "big" ? { id: "big", name: "Big", contextWindow: 200000 } : undefined) },
		workspaceConfigs: {},
	} as unknown as AppContext;
	const socket = {
		chatUsesFolder: () => true,
		reauthed: () => true,
		broadcastPushAllow: (folder: string, on: boolean) => broadcasts.push([folder, on]),
		applyFolder: async () => {
			applyCalls++;
		},
		workspaceReply: async () => workspaceReply,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	const captured = captureConsoleError();
	try {
		await handleWorkspaceConfig(ctx, socket, { type: "workspace.set-config", folder: "fold", config: { pushWithoutAsking: true } });
	} finally {
		captured.restore();
	}
	assert.deepEqual(ctx.workspaceConfigs, { fold: { pushWithoutAsking: true } }, "the folder setting was saved before the audit ran");
	assert.equal(JSON.parse(readFileSync(join(dataDir, "workspace-config.json"), "utf8")).fold.pushWithoutAsking, true, "the save reached disk");
	assert.deepEqual(broadcasts, [["fold", true]], "other tabs still get the broadcast");
	assert.equal(applyCalls, 1, "the folder settings were applied");
	assert.deepEqual(sent, [workspaceReply], "exactly one reply (the workspace dialog), not a router failure");
	assert.ok(captured.lines.some((l) => l.includes("folder audit failed")), "the audit failure is logged loudly");
});

test("ws-replies workspace.set-config: an audit failure on the refused path still refuses whole", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = tempDir("pdw-reply-workspace-config-refused-");
	mkdirSync(join(dataDir, "secrets-audit.log")); // audit append now throws (EISDIR)
	const workspaceReply: ServerMessage = { type: "workspace", folder: "fold" } as ServerMessage;
	const ctx = {
		config: { dataDir },
		settings: { modelId: "big", contextLimit: 100000, maxTurns: 50 },
		models: { getModel: (_provider: string, id: string) => (id === "big" ? { id: "big", name: "Big", contextWindow: 200000 } : undefined) },
		workspaceConfigs: {},
	} as unknown as AppContext;
	const socket = {
		chatUsesFolder: () => true,
		reauthed: () => false,
		refusal,
		broadcastPushAllow: () => assert.fail("a refused save must not broadcast"),
		applyFolder: async () => assert.fail("a refused save must not apply"),
		workspaceReply: async () => workspaceReply,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	const captured = captureConsoleError();
	try {
		await handleWorkspaceConfig(ctx, socket, { type: "workspace.set-config", folder: "fold", config: { pushWithoutAsking: true } });
	} finally {
		captured.restore();
	}
	assert.deepEqual(ctx.workspaceConfigs, {}, "nothing was saved");
	assert.deepEqual(sent, [refusal("change folder push permissions"), workspaceReply], "refusal first, then the resent dialog — exactly one refusal, not a router failure");
	assert.ok(captured.lines.some((l) => l.includes("folder audit failed")), "the audit failure is logged loudly");
});

// --- Bug 4: portal.test lacks the reauth guard -------------------------------------------

test("ws-replies portal.test: without re-authentication it refuses exactly like portal.scan and never tests", async () => {
	const sent: ServerMessage[] = [];
	let testCalls = 0;
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-portal-test-") },
		portalStore: {
			test: async () => {
				testCalls++;
				return "ok";
			},
		},
	} as unknown as AppContext;
	const socket = {
		reauthed: () => false,
		refusal,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handlePortalTest(ctx, socket, { type: "portal.test", name: "h1" });
	assert.equal(testCalls, 0, "the SSH test is not run without re-authentication");
	assert.deepEqual(sent, [{ type: "result", ok: false, reauth: true, error: "Enter the app token again to test a host connection." }], "the refusal mirrors portal.scan with test wording");
});

test("ws-replies portal.test: re-authenticated, it runs the test and replies portal-test", async () => {
	const sent: ServerMessage[] = [];
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-portal-test-ok-") },
		portalStore: { test: async () => "pi-durable-web-ok" },
	} as unknown as AppContext;
	const socket = {
		reauthed: () => true,
		refusal,
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handlePortalTest(ctx, socket, { type: "portal.test", name: "h1" });
	assert.deepEqual(sent, [{ type: "portal-test", name: "h1", ok: true, output: "pi-durable-web-ok" }]);
});

// --- Bug 5: secret-set audit failure flips the reply after the save ----------------------

function secretSocket(sent: ServerMessage[], reauthed: boolean): WsSession {
	return {
		reauthed: () => reauthed,
		secretsReply: () => ({ type: "secrets", available: true, names: [{ name: "my_secret", updatedAt: "t" }], reauthed: true, reauthLeftMs: 1, folders: [], grants: {} }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
}

test("ws-replies secrets.set: an audit failure after the save does not flip the reply to failure", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = tempDir("pdw-reply-secret-audit-");
	mkdirSync(join(dataDir, "secrets-audit.log")); // appending to a directory throws: the audit always fails
	let setCalls = 0;
	const ctx = {
		config: { dataDir },
		secretStore: {
			set: () => {
				setCalls++;
			},
			remove: () => true,
			list: () => [],
		},
	} as unknown as AppContext;
	const captured = captureConsoleError();
	try {
		await handleSecretsSet(ctx, secretSocket(sent, true), { type: "secrets.set", name: "my_secret", value: "v1" });
	} finally {
		captured.restore();
	}
	assert.equal(setCalls, 1, "the secret was saved");
	assert.deepEqual(sent, [{ type: "secrets", available: true, names: [{ name: "my_secret", updatedAt: "t" }], reauthed: true, reauthLeftMs: 1, folders: [], grants: {} }], "the reply is the success payload for the saved secret");
	assert.ok(captured.lines.some((l) => /audit/i.test(l)), "the audit failure is logged loudly, not silently dropped");
});

test("ws-replies secrets.set: a validation problem keeps its verbatim message and never reaches the store", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = tempDir("pdw-reply-secret-validation-");
	let setCalls = 0;
	const ctx = {
		config: { dataDir },
		secretStore: {
			set: () => {
				setCalls++;
			},
			remove: () => true,
			list: () => [],
		},
	} as unknown as AppContext;
	await handleSecretsSet(ctx, secretSocket(sent, true), { type: "secrets.set", name: "my_secret", value: "" });
	assert.equal(setCalls, 0, "an invalid value is refused before the store is touched");
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "Enter a value." }], "the checkSecret message is shown verbatim");
	const lines = auditLines(dataDir);
	assert.equal(lines[lines.length - 1].outcome, "refused", "the refusal is audited");
	assert.equal(lines[lines.length - 1].detail, "Enter a value.");
});

test("ws-replies secrets.set: an unexpected store error gets the generic ref reply, not the raw fs message", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = tempDir("pdw-reply-secret-fs-");
	const ctx = {
		config: { dataDir },
		secretStore: {
			set: () => {
				throw new Error("ENOENT: no such file or directory, open '/data/secrets.json'");
			},
			remove: () => true,
			list: () => [],
		},
	} as unknown as AppContext;
	const captured = captureConsoleError();
	try {
		await handleSecretsSet(ctx, secretSocket(sent, true), { type: "secrets.set", name: "my_secret", value: "v1" });
	} finally {
		captured.restore();
	}
	assert.equal(sent.length, 1, "exactly one reply");
	assert.equal(sent[0].type, "result");
	assert.equal(sent[0].ok, false);
	assert.match((sent[0] as { error?: string }).error ?? "", /^Something went wrong \(ref [^)]+\)\.$/, "the browser sees the generic public-error ref");
	assert.doesNotMatch((sent[0] as { error?: string }).error ?? "", /secrets\.json/, "no filesystem path leaks to the browser");
	const lines = auditLines(dataDir);
	assert.equal(lines[lines.length - 1].outcome, "refused", "the failure is still audited (best-effort audit must not break the reply)");
});

test("ws-replies secrets.remove: the not-re-authenticated refusal is sendable even when its audit throws", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = tempDir("pdw-reply-secret-refused-");
	mkdirSync(join(dataDir, "secrets-audit.log"));
	let removeCalls = 0;
	const ctx = {
		config: { dataDir },
		secretStore: {
			set: () => assert.fail("a refused remove must not set"),
			remove: () => {
				removeCalls++;
				return true;
			},
			list: () => [],
		},
	} as unknown as AppContext;
	const captured = captureConsoleError();
	try {
		await handleSecretsRemove(ctx, secretSocket(sent, false), { type: "secrets.remove", name: "my_secret" });
	} finally {
		captured.restore();
	}
	assert.equal(removeCalls, 0, "nothing is removed without re-authentication");
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "Enter the app token again to change secrets." }], "the refusal reply is sent despite the failing audit");
	assert.ok(captured.lines.some((l) => /audit/i.test(l)), "the audit failure is logged");
});

test("ws-replies secrets.set: a clean save audits ok and replies with the secrets payload", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = tempDir("pdw-reply-secret-ok-");
	const ctx = {
		config: { dataDir },
		secretStore: { set: () => {}, remove: () => true, list: () => [] },
	} as unknown as AppContext;
	await handleSecretsSet(ctx, secretSocket(sent, true), { type: "secrets.set", name: "my_secret", value: "v1" });
	assert.equal(sent[0].type, "secrets");
	const lines = auditLines(dataDir);
	assert.deepEqual(lines.map(({ action, name, outcome }) => ({ action, name, outcome })), [{ action: "set", name: "my_secret", outcome: "ok" }]);
});

// --- Bug 3: mutate-before-persist (settings) --------------------------------------------

test("ws-replies settings.set: a save failure applies nothing and leaves ctx.settings untouched", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = tempDir("pdw-reply-settings-save-");
	mkdirSync(join(dataDir, "settings.json")); // the atomic save throws on rename onto a directory
	let applyCalls = 0;
	const old = { provider: "anthropic", modelId: "old-model", thinkingLevel: "off", contextLimit: 50000, maxTurns: 10 };
	const ctx = {
		config: { dataDir },
		models: { getModel: (_provider: string, id: string) => ({ id, name: "Model One", contextWindow: 200000 }) },
		settings: { ...old },
	} as unknown as AppContext;
	const socket = {
		providerOfMsg: (v: unknown) => (typeof v === "string" ? v : undefined),
		applyToAll: async () => {
			applyCalls++;
		},
		settingsPayload: () => ({ type: "settings", settings: {}, models: {}, contextWindow: 1, gitRemoteUrl: "", ttsUrl: "", sttUrl: "", ttsEmotion: "", version: "t", gitSha: "t" }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	const captured = captureConsoleError();
	try {
		await assert.rejects(
			handleSettings(ctx, socket, { type: "settings.set", provider: "anthropic", modelId: "m1", thinkingLevel: "off", contextLimit: 100000, maxTurns: 50 }),
			"the save error propagates to the router, which answers with the generic failure",
		);
	} finally {
		captured.restore();
	}
	assert.equal(applyCalls, 0, "no chat has the unsaved settings applied");
	assert.deepEqual(ctx.settings, old, "ctx.settings is unchanged");
	assert.deepEqual(sent, [], "no success payload is sent");
});

test("ws-replies settings.set: persist happens before apply (the file already holds the new settings during applyToAll)", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = tempDir("pdw-reply-settings-order-");
	const seenDuringApply: unknown[] = [];
	const ctx = {
		config: { dataDir },
		models: { getModel: (_provider: string, id: string) => ({ id, name: "Model One", contextWindow: 200000 }) },
		settings: { provider: "anthropic", modelId: "old-model", thinkingLevel: "off", contextLimit: 50000, maxTurns: 10 },
	} as unknown as AppContext;
	const socket = {
		providerOfMsg: (v: unknown) => (typeof v === "string" ? v : undefined),
		applyToAll: async () => {
			seenDuringApply.push(JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")).modelId);
		},
		settingsPayload: () => ({ type: "settings", settings: {}, models: {}, contextWindow: 1, gitRemoteUrl: "", ttsUrl: "", sttUrl: "", ttsEmotion: "", version: "t", gitSha: "t" }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleSettings(ctx, socket, { type: "settings.set", provider: "anthropic", modelId: "m1", thinkingLevel: "off", contextLimit: 100000, maxTurns: 50 });
	assert.deepEqual(seenDuringApply, ["m1"], "settings.json already holds the new model when chats are applied");
	assert.equal(ctx.settings.modelId, "m1");
	assert.equal(sent.length, 1, "the settings payload is sent once");
});

test("ws-replies settings.set LAN-GUI: a save failure restores the previous allow file", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = tempDir("pdw-reply-lan-save-");
	mkdirSync(join(dataDir, "settings.json")); // the atomic save throws on rename onto a directory
	const allowDir = tempDir("pdw-reply-lan-allow-");
	const allowPath = join(allowDir, "allow.txt");
	writeFileSync(allowPath, "10.0.0.0/8\n");
	const prevEnv = process.env.EGRESS_ALLOW_FILE;
	process.env.EGRESS_ALLOW_FILE = allowPath;
	let applyCalls = 0;
	const old = { provider: "anthropic", modelId: "old-model", thinkingLevel: "off", contextLimit: 50000, maxTurns: 10, lanAllowCidrs: "10.0.0.0/8" };
	const ctx = {
		config: { dataDir },
		models: { getModel: (_provider: string, id: string) => ({ id, name: "Model One", contextWindow: 200000 }) },
		settings: { ...old },
	} as unknown as AppContext;
	const socket = {
		providerOfMsg: (v: unknown) => (typeof v === "string" ? v : undefined),
		applyToAll: async () => {
			applyCalls++;
		},
		settingsPayload: () => ({ type: "settings", settings: {}, models: {}, contextWindow: 1, gitRemoteUrl: "", ttsUrl: "", sttUrl: "", ttsEmotion: "", version: "t", gitSha: "t" }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	const captured = captureConsoleError();
	try {
		await assert.rejects(
			handleSettings(ctx, socket, { type: "settings.set", provider: "anthropic", modelId: "m1", thinkingLevel: "off", contextLimit: 100000, maxTurns: 50, lanAllowCidrs: "192.168.0.0/16" }),
			"the save error propagates to the router, which answers with the generic failure",
		);
	} finally {
		captured.restore();
		if (prevEnv === undefined) delete process.env.EGRESS_ALLOW_FILE;
		else process.env.EGRESS_ALLOW_FILE = prevEnv;
	}
	assert.equal(readFileSync(allowPath, "utf8"), "10.0.0.0/8\n", "the allow file is restored to the pre-save ranges, so egress matches the unsaved settings");
	assert.equal(applyCalls, 0, "no chat has the unsaved settings applied");
	assert.deepEqual(ctx.settings, old, "ctx.settings is unchanged");
	assert.deepEqual(sent, [], "no success payload is sent");
});


test("ws-replies settings.chat-instructions: a save failure leaves the live map untouched and applies nothing", async () => {
	const sent: ServerMessage[] = [];
	let applyCalls = 0;
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-instructions-save-") },
		backend: {
			loadKind: () => new Map(),
			replaceKind: () => {
				throw new Error("chat db unavailable");
			},
		},
		chatInstructions: { "7": "old text" },
	} as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		applyChat: async () => {
			applyCalls++;
		},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await assert.rejects(handleChatInstructions(ctx, socket, { type: "settings.chat-instructions", text: "new text" }));
	assert.deepEqual(ctx.chatInstructions, { "7": "old text" }, "the in-memory map is not mutated when the save fails");
	assert.equal(applyCalls, 0, "the chat is not re-applied with unsaved instructions");
	assert.deepEqual(sent, [], "no success reply is sent");
});

test("ws-replies settings.chat-instructions: a good save updates the map, applies, and replies", async () => {
	const sent: ServerMessage[] = [];
	const savedKinds: [string, Map<string, string>][] = [];
	let applyCalls = 0;
	const ctx = {
		config: { dataDir: tempDir("pdw-reply-instructions-ok-") },
		backend: {
			loadKind: () => new Map(),
			replaceKind: (kind: string, map: Map<string, string>) => savedKinds.push([kind, map]),
		},
		chatInstructions: { "7": "old text" },
	} as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		applyChat: async () => {
			applyCalls++;
		},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleChatInstructions(ctx, socket, { type: "settings.chat-instructions", text: "new text" });
	assert.deepEqual(ctx.chatInstructions, { "7": "new text" });
	assert.deepEqual(savedKinds, [["chatInstructions", new Map([["7", "new text"]])]], "the candidate map is what was persisted");
	assert.equal(applyCalls, 1);
	assert.deepEqual(sent, [{ type: "chat-instructions", conversationId: 7, instructions: "new text" }]);
});

// --- CHILD-CONTROLS: per-chat controls on task-owned subagent chats -------------------
// A subagent chat keeps its spawn-time model/thinking/instructions and its parent switches
// (CHILD-SETTINGS), so per-chat writes under the child id must refuse honestly instead of
// storing an override and replying as if applied. Forking is the workaround. BC protection
// patches (no `on`) are the exception: the BC hooks resolve protection per conversation id
// at request time, so they genuinely take effect in the child.

test("child-controls chat-model: task-owned chat is refused, nothing stored or applied", async () => {
	const sent: ServerMessage[] = [];
	let updateCalls = 0;
	let applyCalls = 0;
	const ctx = {
		conversationIndex: { get: (n: number) => (n === 9 ? { id: 9, parentId: null, taskOwned: true } : undefined) },
		subagentParents: {},
		models: { getModel: (_provider: string, id: string) => ({ id, name: "Model One", contextWindow: 200000 }) },
		settings: { provider: "anthropic", modelId: "old-model", thinkingLevel: "off", contextLimit: 50000, maxTurns: 10 },
		chatModels: { update: () => { updateCalls++; } },
	} as unknown as AppContext;
	const socket = {
		providerOfMsg: (v: unknown) => (typeof v === "string" ? v : undefined),
		active: { id: 9 },
		applyChat: async () => { applyCalls++; },
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleChatModel(ctx, socket, { type: "settings.chat-model", modelId: "claude-haiku-5-5" });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "This chat is a subagent: it keeps the model it was spawned with, so per-chat model changes do not apply. Fork this chat to change its model." }], "honest refusal reply");
	assert.equal(updateCalls, 0, "no own-id override stored");
	assert.equal(applyCalls, 0, "applyChat not reached");
});

test("child-controls chat-model: subagentParents-only child is refused too", async () => {
	const sent: ServerMessage[] = [];
	let updateCalls = 0;
	const ctx = {
		conversationIndex: { get: () => undefined },
		subagentParents: { "9": { role: "worker", parentId: "7" } },
		models: { getModel: (_provider: string, id: string) => ({ id, name: "Model One", contextWindow: 200000 }) },
		settings: { provider: "anthropic", modelId: "old-model", thinkingLevel: "off", contextLimit: 50000, maxTurns: 10 },
		chatModels: { update: () => { updateCalls++; } },
	} as unknown as AppContext;
	const socket = {
		providerOfMsg: (v: unknown) => (typeof v === "string" ? v : undefined),
		active: { id: 9 },
		applyChat: async () => assert.fail("applyChat must not run for a refused subagent model change"),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleChatModel(ctx, socket, { type: "settings.chat-model", modelId: "claude-haiku-5-5" });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "This chat is a subagent: it keeps the model it was spawned with, so per-chat model changes do not apply. Fork this chat to change its model." }]);
	assert.equal(updateCalls, 0);
});

test("child-controls chat-model: unknown model on a task-owned chat gets the validation error first", async () => {
	const sent: ServerMessage[] = [];
	let updateCalls = 0;
	const ctx = {
		conversationIndex: { get: (n: number) => (n === 9 ? { id: 9, parentId: null, taskOwned: true } : undefined) },
		subagentParents: {},
		models: { getModel: () => undefined },
		settings: { provider: "anthropic", modelId: "old-model", thinkingLevel: "off", contextLimit: 50000, maxTurns: 10 },
		chatModels: { update: () => { updateCalls++; } },
	} as unknown as AppContext;
	const socket = {
		providerOfMsg: (v: unknown) => (typeof v === "string" ? v : undefined),
		active: { id: 9 },
		applyChat: async () => assert.fail("applyChat must not run for a refused subagent model change"),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleChatModel(ctx, socket, { type: "settings.chat-model", modelId: "nope-model", provider: "anthropic" });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "Unknown model." }], "validation runs before the subagent refusal (reviewer LOW)");
	assert.equal(updateCalls, 0);
});

test("child-controls thinking: task-owned chat is refused, store untouched", async () => {
	const sent: ServerMessage[] = [];
	let updateCalls = 0;
	let applyCalls = 0;
	const ctx = {
		conversationIndex: { get: (n: number) => (n === 9 ? { id: 9, parentId: null, taskOwned: true } : undefined) },
		subagentParents: {},
		thinking: { update: () => { updateCalls++; return "high"; } },
	} as unknown as AppContext;
	const socket = {
		active: { id: 9 },
		applyChat: async () => { applyCalls++; },
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleThinking(ctx, socket, { type: "settings.thinking", level: "high" });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "This chat is a subagent: it keeps the thinking level it was spawned with, so per-chat thinking changes do not apply. Fork this chat to change it." }]);
	assert.equal(updateCalls, 0);
	assert.equal(applyCalls, 0);
});

test("child-controls delegates: task-owned toggle is refused (switch reads parent)", async () => {
	const sent: ServerMessage[] = [];
	let updateCalls = 0;
	let applyCalls = 0;
	const ctx = {
		conversationIndex: { get: (n: number) => (n === 9 ? { id: 9, parentId: null, taskOwned: true } : undefined) },
		subagentParents: {},
		delegates: { update: () => { updateCalls++; return false; } },
	} as unknown as AppContext;
	const socket = {
		active: { id: 9 },
		applyChat: async () => { applyCalls++; },
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleDelegates(ctx, socket, { type: "settings.delegates", on: false });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "This chat is a subagent: its delegates switch is read from the parent chat, so this toggle does not apply. Fork this chat to change it." }]);
	assert.equal(updateCalls, 0);
	assert.equal(applyCalls, 0);
});

test("child-controls keep-going: task-owned frame is refused, store untouched", async () => {
	const sent: ServerMessage[] = [];
	let updateCalls = 0;
	let applyCalls = 0;
	const ctx = {
		conversationIndex: { get: (n: number) => (n === 9 ? { id: 9, parentId: null, taskOwned: true } : undefined) },
		subagentParents: {},
		keepGoing: { update: () => { updateCalls++; return { on: true, maxContinues: 5 }; } },
	} as unknown as AppContext;
	const socket = {
		active: { id: 9 },
		applyChat: async () => { applyCalls++; },
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleKeepGoing(ctx, socket, { type: "settings.keep-going", on: true, maxContinues: 5 });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "This chat is a subagent: its keep-going switch is read from the parent chat, so this toggle does not apply. Fork this chat to change it." }]);
	assert.equal(updateCalls, 0);
	assert.equal(applyCalls, 0);
});

test("child-controls billion-context: `on` toggle refused on task-owned, protection-only allowed", async () => {
	const sent: ServerMessage[] = [];
	let updateCalls = 0;
	let patchCalls = 0;
	let applyCalls = 0;
	const stored: Record<string, unknown> = { on: true };
	const ctx = {
		conversationIndex: { get: (n: number) => (n === 9 ? { id: 9, parentId: null, taskOwned: true } : undefined) },
		subagentParents: {},
		billionContext: {
			update: () => { updateCalls++; },
			updateProtection: (_id: number, patch: Record<string, unknown>) => { patchCalls++; Object.assign(stored, patch); return { ...stored }; },
			configFor: () => ({ ...stored }),
		},
	} as unknown as AppContext;
	const socket = {
		active: { id: 9 },
		applyChat: async () => { applyCalls++; },
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleBillionContext(ctx, socket, { type: "settings.billion-context", on: false });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "This chat is a subagent: its billion-context switch is read from the parent chat, so this toggle does not apply. Fork this chat to change it." }], "on toggle refused");
	assert.equal(updateCalls, 0, "switch store untouched");
	assert.equal(applyCalls, 0, "applyChat not reached for the refused toggle");
	sent.length = 0;
	await handleBillionContext(ctx, socket, { type: "settings.billion-context", protectedTools: ["bash"] });
	assert.equal(patchCalls, 1, "protection-only patch still applies in the child (resolved per conversation id)");
	assert.equal(applyCalls, 1, "protection frame still applies the chat");
	assert.deepEqual(sent, [{ type: "billioncontext", conversationId: 9, on: true, config: { on: true, protectedTools: ["bash"] } }], "protection reply unchanged");
});

test("child-controls billion-context: combined on+protection frame refused atomically; non-boolean on never flips", async () => {
	const sent: ServerMessage[] = [];
	let updateCalls = 0;
	let patchCalls = 0;
	let applyCalls = 0;
	const stored: Record<string, unknown> = { on: true };
	const ctx = {
		conversationIndex: { get: (n: number) => (n === 9 ? { id: 9, parentId: null, taskOwned: true } : undefined) },
		subagentParents: {},
		billionContext: {
			update: () => { updateCalls++; },
			updateProtection: (_id: number, patch: Record<string, unknown>) => { patchCalls++; Object.assign(stored, patch); return { ...stored }; },
			configFor: () => ({ ...stored }),
		},
	} as unknown as AppContext;
	const socket = {
		active: { id: 9 },
		applyChat: async () => { applyCalls++; },
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleBillionContext(ctx, socket, { type: "settings.billion-context", on: false, protectedTools: ["bash"] });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "This chat is a subagent: its billion-context switch is read from the parent chat, so this toggle does not apply. Fork this chat to change it." }], "combined frame refused");
	assert.equal(updateCalls, 0, "switch store untouched");
	assert.equal(patchCalls, 0, "protection not applied either (atomic refusal)");
	assert.equal(applyCalls, 0, "applyChat not reached");
	sent.length = 0;
	await handleBillionContext(ctx, socket, { type: "settings.billion-context", on: "false", protectedTools: ["bash"] } as never);
	assert.equal(updateCalls, 0, "non-boolean on never flips the switch");
	assert.equal(patchCalls, 1, "protection patch still applies");
	assert.equal(applyCalls, 1, "protection frame still applies the chat");
});

test("child-controls chat-instructions: task-owned chat is refused, nothing persisted", async () => {
	const sent: ServerMessage[] = [];
	let saves = 0;
	let applyCalls = 0;
	const ctx = {
		config: { dataDir: tempDir("pdw-child-instructions-") },
		backend: { loadKind: () => new Map(), replaceKind: () => { saves++; } },
		conversationIndex: { get: (n: number) => (n === 9 ? { id: 9, parentId: null, taskOwned: true } : undefined) },
		subagentParents: {},
		chatInstructions: { "9": "old text" },
	} as unknown as AppContext;
	const socket = {
		active: { id: 9 },
		applyChat: async () => { applyCalls++; },
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleChatInstructions(ctx, socket, { type: "settings.chat-instructions", text: "new text" });
	assert.deepEqual(sent, [{ type: "result", ok: false, error: "This chat is a subagent: it keeps the role prompt it was spawned with, so per-chat instructions do not apply. Fork this chat to change them." }]);
	assert.equal(saves, 0, "nothing persisted");
	assert.deepEqual(ctx.chatInstructions, { "9": "old text" }, "in-memory map unchanged");
	assert.equal(applyCalls, 0);
});

test("child-controls control: thinking on a normal chat still applies and replies", async () => {
	const sent: ServerMessage[] = [];
	let applyCalls = 0;
	const ctx = {
		conversationIndex: { get: () => undefined },
		subagentParents: {},
		thinking: { update: (_id: number, level: string | null) => level },
	} as unknown as AppContext;
	const socket = {
		active: { id: 7 },
		applyChat: async () => { applyCalls++; },
		settingsFor: () => ({ thinkingLevel: "off" }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleThinking(ctx, socket, { type: "settings.thinking", level: "high" });
	assert.equal(applyCalls, 1);
	assert.deepEqual(sent, [{ type: "thinking", conversationId: 7, level: "high", global: "off" }]);
});


// --- Bug 3: mutate-before-persist (schedules) -------------------------------------------

const existingSchedule = () => ({ id: "s1", title: "T", chatId: "7", content: "c", timing: { kind: "every", everySeconds: 3600 } as const, paused: false, createdAt: 1, nextRunAt: 2 });

function scheduleSocket(sent: ServerMessage[], broadcasts: { count: number }): WsSession {
	return {
		active: { id: 7 },
		broadcastSchedules: () => {
			broadcasts.count++;
		},
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
}

test("ws-replies schedule.add: a save failure does not resurrect the record in memory or broadcast it", async () => {
	const sent: ServerMessage[] = [];
	const broadcasts = { count: 0 };
	const dataDir = tempDir("pdw-reply-sched-add-");
	mkdirSync(join(dataDir, "schedules.json"));
	const existing = existingSchedule();
	const ctx = {
		config: { dataDir },
		schedules: [existing],
		harness: { conversation: async () => ({}) },
	} as unknown as AppContext;
	const socket = { ...scheduleSocket(sent, broadcasts), } as WsSession;
	await assert.rejects(handleScheduleAdd(ctx, socket, { type: "schedule.add", content: "hello", timing: { kind: "every", everySeconds: 3600 } }));
	assert.deepEqual(ctx.schedules, [existing], "the unsaved record is not kept in memory (it would resurrect on the next save)");
	assert.equal(broadcasts.count, 0, "nothing is broadcast");
	assert.deepEqual(sent, [], "no success reply is sent");
});

test("ws-replies schedule.delete: a save failure keeps the record in memory", async () => {
	const sent: ServerMessage[] = [];
	const broadcasts = { count: 0 };
	const dataDir = tempDir("pdw-reply-sched-delete-");
	mkdirSync(join(dataDir, "schedules.json"));
	const existing = existingSchedule();
	const ctx = { config: { dataDir }, schedules: [existing] } as unknown as AppContext;
	await assert.rejects(handleScheduleDelete(ctx, scheduleSocket(sent, broadcasts), { type: "schedule.delete", id: "s1" }));
	assert.deepEqual(ctx.schedules, [existing], "the record survives in memory when its deletion was not persisted");
	assert.equal(broadcasts.count, 0);
	assert.deepEqual(sent, []);
});

test("ws-replies schedule.toggle: a save failure leaves paused/nextRunAt untouched", async () => {
	const sent: ServerMessage[] = [];
	const broadcasts = { count: 0 };
	const dataDir = tempDir("pdw-reply-sched-toggle-");
	mkdirSync(join(dataDir, "schedules.json"));
	const rec = { ...existingSchedule(), paused: true, nextRunAt: 42 };
	const ctx = { config: { dataDir }, schedules: [rec] } as unknown as AppContext;
	await assert.rejects(handleScheduleToggle(ctx, scheduleSocket(sent, broadcasts), { type: "schedule.toggle", id: "s1" }));
	assert.equal(rec.paused, true, "paused is unchanged");
	assert.equal(rec.nextRunAt, 42, "nextRunAt is unchanged");
	assert.equal(broadcasts.count, 0);
	assert.deepEqual(sent, []);
});

test("ws-replies schedule.run: a pre-submit save failure does not submit and rolls lastRunAt back", async () => {
	const sent: ServerMessage[] = [];
	const broadcasts = { count: 0 };
	const dataDir = tempDir("pdw-reply-sched-run-fail-");
	mkdirSync(join(dataDir, "schedules.json"));
	const rec = { ...existingSchedule() };
	let submitCalls = 0;
	const ctx = { config: { dataDir }, schedules: [rec] } as unknown as AppContext;
	const socket = {
		...scheduleSocket(sent, broadcasts),
		submitSchedulePrompt: async () => {
			submitCalls++;
			return "submitted";
		},
	} as unknown as WsSession;
	await assert.rejects(handleScheduleRun(ctx, socket, { type: "schedule.run", id: "s1" }));
	assert.equal(submitCalls, 0, "the prompt is not submitted when the durable intent could not be persisted");
	assert.equal(rec.lastRunAt, undefined, "lastRunAt is rolled back");
	assert.equal(broadcasts.count, 0);
	assert.deepEqual(sent, []);
});

test("ws-replies schedule.run: lastRunAt is persisted BEFORE the submit, outcome after", async () => {
	const sent: ServerMessage[] = [];
	const broadcasts = { count: 0 };
	const dataDir = tempDir("pdw-reply-sched-run-order-");
	const rec = { ...existingSchedule() };
	let lastRunAtDuringSubmit: unknown;
	let savedDuringSubmit: Record<string, unknown>[] = [];
	const ctx = { config: { dataDir }, schedules: [rec] } as unknown as AppContext;
	const socket = {
		...scheduleSocket(sent, broadcasts),
		submitSchedulePrompt: async () => {
			lastRunAtDuringSubmit = rec.lastRunAt;
			savedDuringSubmit = JSON.parse(readFileSync(join(dataDir, "schedules.json"), "utf8")) as Record<string, unknown>[];
			return "submitted";
		},
	} as unknown as WsSession;
	await handleScheduleRun(ctx, socket, { type: "schedule.run", id: "s1" });
	assert.equal(typeof lastRunAtDuringSubmit, "number", "lastRunAt is set before submitting");
	assert.equal(savedDuringSubmit[0].lastRunAt, lastRunAtDuringSubmit, "lastRunAt is already on disk when the prompt submits (a crash cannot double-run)");
	assert.equal(rec.lastOutcome, "submitted");
	const savedAfter = JSON.parse(readFileSync(join(dataDir, "schedules.json"), "utf8")) as Record<string, unknown>[];
	assert.equal(savedAfter[0].lastOutcome, "submitted", "the outcome is persisted after submitting");
	assert.equal(broadcasts.count, 1);
	assert.deepEqual(sent, [{ type: "result", ok: true }]);
});

test("ws-replies schedule.run: a post-submit persist failure still replies success (the run happened) and logs loudly", async () => {
	const sent: ServerMessage[] = [];
	const broadcasts = { count: 0 };
	const dataDir = tempDir("pdw-reply-sched-run-postfail-");
	const rec = { ...existingSchedule() };
	let submitCalls = 0;
	const ctx = { config: { dataDir }, schedules: [rec] } as unknown as AppContext;
	const socket = {
		...scheduleSocket(sent, broadcasts),
		submitSchedulePrompt: async () => {
			submitCalls++;
			// Sabotage only the post-submit save: replace the schedules file with a directory.
			rmSync(join(dataDir, "schedules.json"));
			mkdirSync(join(dataDir, "schedules.json"));
			return "submitted";
		},
	} as unknown as WsSession;
	const captured = captureConsoleError();
	try {
		await handleScheduleRun(ctx, socket, { type: "schedule.run", id: "s1" });
	} finally {
		captured.restore();
	}
	assert.equal(submitCalls, 1, "the prompt was submitted");
	assert.equal(rec.lastOutcome, "submitted", "the in-memory outcome records the run");
	assert.equal(broadcasts.count, 1, "clients still see the run outcome");
	assert.deepEqual(sent, [{ type: "result", ok: true }], "the reply stays success: the run happened and cannot be rolled back");
	assert.ok(captured.lines.some((l) => /schedule/i.test(l) && /outcome|persist|save/i.test(l)), "the persist failure is logged loudly");
});

// --- Bug 6: audio.url changes voice URLs with no audit entry -----------------------------

test("ws-replies audio.url: a successful change is audited like auth.set/auth.clear", async () => {
	const sent: ServerMessage[] = [];
	const dataDir = tempDir("pdw-reply-audio-");
	const voiceSettings: ServerMessage = { type: "settings", settings: {}, models: {}, contextWindow: 1, gitRemoteUrl: "", ttsUrl: "", sttUrl: "", ttsEmotion: "", version: "t", gitSha: "t" };
	const ctx = {
		config: { dataDir, audioTtsUrl: "", audioSttUrl: "", audioUrl: "", audioTtsEmotion: "", audioSttModel: "stt-m", audioTtsModel: "tts-m" },
		voice: null,
	} as unknown as AppContext;
	const socket = {
		reauthed: () => true,
		refusal,
		settingsPayload: () => voiceSettings,
		voiceMessage: () => ({ type: "voice", available: true, ttsAvailable: true, sttAvailable: true, maxSpeechChars: 1000 }),
		send: (payload: ServerMessage) => sent.push(payload),
	} as unknown as WsSession;
	await handleAudioUrl(ctx, socket, { type: "audio.url", ttsUrl: "http://127.0.0.1:8085", sttUrl: "http://127.0.0.1:8086" });
	assert.deepEqual(sent.map((m) => m.type), ["settings", "voice"], "the settings and voice replies are sent");
	assert.notEqual(ctx.voice, null, "the voice client is rebuilt");
	const lines = auditLines(dataDir);
	assert.deepEqual(
		lines.map(({ action, name, outcome }) => ({ action, name, outcome })),
		[{ action: "set", name: "audio-url", outcome: "ok" }],
		"the URL change leaves a secret-audit entry (mirroring the auth.set shape)",
	);
	const saved = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as Record<string, unknown>;
	assert.equal(saved.ttsUrl, "http://127.0.0.1:8085");
	assert.equal(saved.sttUrl, "http://127.0.0.1:8086");
});
