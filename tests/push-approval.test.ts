// github_push end to end: the run parks on the approval card, Approve pushes, Reject pushes nothing. Uses a real git repo
// and bare origin on disk; the runner is a fetch stub that returns a real bundle; the model is the faux provider.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry, Harness, type TaskId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { GitPushService } from "../src/git/git-push.ts";
import { GITHUB_PUSH_TOOL, PushDecisionSignal, githubPushExtension, pendingPushes } from "../src/git/push-approval.ts";
import { pushDecisionMessage, pushSummaryLine, PUSH_CHOICES } from "../public/views/push-view.js";
import { effectivePushAllowed, foldersToMigrate, isAllowed, loadAllowances, saveAllowances, withAllowance } from "../src/git/push-allowlist.ts";

const ident = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "init.defaultBranch=main"];
const git = (cwd: string, args: string[]) => execFileSync("git", [...ident, ...args], { cwd, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } }).trim();
function commit(repo: string, file: string, text: string, message: string) {
	writeFileSync(join(repo, file), text);
	git(repo, ["add", file]);
	git(repo, ["commit", "-q", "-m", message]);
	return git(repo, ["rev-parse", "HEAD"]);
}

async function waitFor<T>(read: () => T | undefined, ms = 15000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = read();
		if (v !== undefined) return v;
		if (Date.now() > end) throw new Error("timed out waiting");
		await new Promise((r) => setTimeout(r, 50));
	}
}

// Runs one github_push call with the given decision and returns what happened. The helper does not decide whether a card
// should show: it waits until either a card or the model's final "Done." appears, and each test asserts which one.
// allowedIds records every conversation id the allowed callback received.
async function run(decision: "approve" | "reject", granted = true, allowed: (conversationId: string) => boolean = () => false, branch = "main", remote?: { host: string; path?: string }, directory?: string, folderName = "", remoteAllowed: (conversationId: string, host: string) => boolean = () => true, omitRemoteAllowed = false, beforeSignal?: () => void, extraArgs: Record<string, unknown> = {}) {
	const root = mkdtempSync(join(tmpdir(), "pdw-push-"));
	const origin = join(root, "origin.git");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	const work = join(root, "work");
	execFileSync("git", ["init", "-q", "-b", "main", work]);
	let tip = commit(work, "notes.md", "hello", "add notes");
	if (directory && !directory.includes("..") && !directory.startsWith("/")) {
		const nested = join(work, directory);
		mkdirSync(nested, { recursive: true });
		git(nested, ["init", "-q", "-b", "main"]);
		tip = commit(nested, "nested.md", "nested", "nested commit");
	}
	if (branch !== "main") git(work, ["branch", branch]);

	// The runner serves a bundle of exactly the branch asked for, as the real runner does.
	const fetchImpl = (async (_url: string, init?: { body?: string }) => {
		const file = join(root, "served.bundle");
		const parsed = JSON.parse(init?.body ?? "{}") as { branch?: string; directory?: string };
		const wanted = parsed.branch ?? "main";
		git(parsed.directory ? join(work, parsed.directory) : work, ["bundle", "create", file, `refs/heads/${wanted}`]);
		return new Response(readFileSync(file), { status: 200 });
	}) as typeof fetch;
	const bundleCalls: string[] = [];
	// The remote-host bundle, when the test asks for one: a real bundle of the branch, as the portal would return.
	const remoteBundle = async (host: string, _path: string, wanted: string): Promise<Buffer> => {
		bundleCalls.push(host);
		const file = join(root, "remote.bundle");
		git(work, ["bundle", "create", file, `refs/heads/${wanted}`]);
		return readFileSync(file);
	};
	const service = new GitPushService({ dataDir: join(root, "data"), runnerUrl: "http://runner.test", runnerToken: "r".repeat(32), remoteUrl: origin, getToken: () => "test-token", fetchImpl, ...(remote ? { remoteBundle } : {}) });

	const faux = fauxProvider();
	const models = createModels();
	models.setProvider(faux.provider);
	const registry = createRegistry();
	const allowedIds: string[] = [];
	if (omitRemoteAllowed) {
		registry.install(githubPushExtension(service, () => granted, () => folderName, (id) => {
			allowedIds.push(id);
			return allowed(id);
		}));
	} else {
		registry.install(githubPushExtension(service, () => granted, () => folderName, (id) => {
			allowedIds.push(id);
			return allowed(id);
		}, remoteAllowed));
	}
	const storage = await openNodeSqliteStorage(join(root, "session.sqlite"));
	const harness = await Harness.open(storage, { models, registry }, BACKGROUND_CONTEXT);
	harness.resume();
	try {
		const model = faux.getModel();
		const chat = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: model.provider, modelId: model.id } } });
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall(GITHUB_PUSH_TOOL, { reason: "Save my notes", ...(branch !== "main" ? { branch } : {}), ...(directory ? { directory } : {}), ...(remote ? { host: remote.host, ...(remote.path ? { remotePath: remote.path } : {}) } : {}), ...extraArgs }, { id: "p1" })], { stopReason: "toolUse" }),
			fauxAssistantMessage("Done."),
		]);
		const watch = await chat.watch(BACKGROUND_CONTEXT);
		watch.start(() => {});
		try {
			await chat.submit({ type: "input", content: "push my notes", whenBusy: "followUp" }, BACKGROUND_CONTEXT);
			const done = () => JSON.stringify(watch.value.entries).includes("Done.");
			const card = await waitFor(() => pendingPushes(watch.value.docs)[0] ?? (done() ? null : undefined));
			if (card === null) return { card: undefined, entries: JSON.stringify(watch.value.entries), origin, tip, watch, allowedIds, chatId: String(chat.id), bundleCalls, dataDir: join(root, "data") };
			beforeSignal?.();
			const result = await harness.signal(card.taskId as unknown as TaskId, PushDecisionSignal, card.key, { approve: decision === "approve" }, BACKGROUND_CONTEXT);
			assert.equal(result, "delivered");
			await waitFor(() => (done() ? true : undefined));
			return { card, entries: JSON.stringify(watch.value.entries), origin, tip, watch, allowedIds, chatId: String(chat.id), bundleCalls, dataDir: join(root, "data") };
		} finally {
			await watch.stop();
		}
	} finally {
		await harness.close(BACKGROUND_CONTEXT);
	}
}

test("approval card shows the commits and files before anything is pushed", async () => {
	const r = await run("approve");
	assert.equal(r.card.tip, r.tip);
	assert.equal(r.card.reason, "Save my notes");
	assert.equal(r.card.commitCount, 1);
	assert.deepEqual(r.card.files, [{ status: "A", path: "notes.md" }]);
	assert.equal(r.card.branch, "main");
});

test("Approve pushes exactly the proposed commit to origin main", async () => {
	const r = await run("approve");
	assert.equal(git(r.origin, ["rev-parse", "main"]), r.tip);
	assert.match(r.entries, /Pushed 1 commit\(s\) to origin main/);
});

test("Reject pushes nothing: origin has no main, and the model is told", async () => {
	const r = await run("reject");
	assert.equal(git(r.origin, ["for-each-ref", "--format=%(refname)"]), "", "origin still empty");
	assert.match(r.entries, /The user rejected the push\. Nothing was pushed\./);
});

test("no grant for the folder: no approval card, nothing pushed, the model is told", async () => {
	const r = await run("approve", false);
	assert.equal(r.card, undefined, "no card");
	assert.equal(git(r.origin, ["for-each-ref", "--format=%(refname)"]), "", "origin still empty");
	assert.match(r.entries, /This folder has no access to github_repo_token/);
});

test("Allow always never skips the card for main, even when this chat has the setting on", async () => {
	const r = await run("reject", true, () => true);
	assert.ok(r.card, "approval card shown for main");
	assert.equal(r.card.branch, "main");
	assert.equal(git(r.origin, ["for-each-ref", "--format=%(refname)"]), "", "reject: nothing pushed to main");
});

test("Allow always on a non-main branch pushes without a card, and the transcript says so", async () => {
	const r = await run("reject", true, () => true, "agent/notes-1");
	assert.equal(r.card, undefined, "no card for an agent branch when allowed");
	assert.deepEqual(r.allowedIds, [r.chatId], "the rule was asked for this chat");
	assert.equal(git(r.origin, ["rev-parse", "agent/notes-1"]), r.tip, "pushed the proposed tip to the agent branch");
	assert.match(r.entries, /Sent without asking: Allow always is on for this folder, branch agent\/notes-1/);
});

test("Allow always is per chat: another chat still gets a card", async () => {
	// The grant is for the chat it was set on. The callback is given this chat's id and answers no for it, because
	// only "some-other-chat" is on. So the card must show, and the id it was asked about must be this chat's.
	const r = await run("approve", true, (conversationId) => conversationId === "some-other-chat", "agent/notes-1");
	assert.deepEqual(r.allowedIds, [r.chatId], "the rule was asked for this chat's id");
	assert.ok(r.card, "card shown for this chat");
});

test("allow always file: on, off, unknown chat and bad file fail closed", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-allow-"));
	assert.deepEqual(loadAllowances(dir), {}, "missing file means none");
	const on = withAllowance({}, "chat-a", true);
	assert.equal(isAllowed(on, "chat-a"), true);
	assert.equal(isAllowed(on, "chat-b"), false, "other chat not covered");
	assert.deepEqual(withAllowance(on, "chat-a", false), {}, "off removes the chat");
	saveAllowances(dir, on);
	assert.deepEqual(loadAllowances(dir), on);
	writeFileSync(join(dir, "push-allow.json"), "not json");
	assert.deepEqual(loadAllowances(dir), {}, "unreadable file means none");
});

test("folder level: effective allowance inherits the folder setting, legacy per-chat entries still count", () => {
	assert.equal(effectivePushAllowed(true, {}, "chat-a"), true, "folder on covers a chat with no legacy entry");
	assert.equal(effectivePushAllowed(false, {}, "chat-a"), false, "folder off and no legacy entry: asks");
	assert.equal(effectivePushAllowed(false, { "chat-a": true }, "chat-a"), true, "legacy entry still counts (pre-migration safety)");
	assert.equal(effectivePushAllowed(false, { "chat-a": true }, "chat-b"), false, "a legacy entry covers only its own chat");
});

test("folder level: migration turns on each allowed chat's effective folder, de-duplicated", () => {
	const folderOf = (id: string) => ({ a: "notes", b: "notes", c: "pdw-chat-c" } as Record<string, string>)[id] ?? "";
	assert.deepEqual(foldersToMigrate({}, folderOf), []);
	assert.deepEqual(foldersToMigrate({ a: true, b: true, c: true }, folderOf), ["notes", "pdw-chat-c"], "two chats in one folder migrate it once; a folderless chat migrates its private folder");
	assert.deepEqual(foldersToMigrate({ a: false }, folderOf), [], "only true entries migrate");
});

test("the card choices: Allow always is an approval only, and a rejection never turns it on", () => {
	const push = { taskId: 4, key: "k" };
	const labels = PUSH_CHOICES.map(([label]) => label);
	assert.deepEqual(labels, ["Push", "Push and turn on Pushes without asking", "Decline"], "plain-words labels; ids/values unchanged below");
	assert.deepEqual(PUSH_CHOICES, [["Push", true, false], ["Push and turn on Pushes without asking", true, true], ["Decline", false, false]]);
	assert.deepEqual(pushDecisionMessage(push, true, true), { type: "push.decide", taskId: 4, key: "k", approve: true, allowAlways: true });
	assert.deepEqual(pushDecisionMessage(push, false, true), { type: "push.decide", taskId: 4, key: "k", approve: false, allowAlways: false });
});

test("the card helpers build the decision message and the summary line", () => {
	const push = { taskId: 4, key: "k", commitCount: 2, filesTotal: 301, files: new Array(300).fill({ status: "M", path: "x" }) };
	assert.deepEqual(pushDecisionMessage(push, true), { type: "push.decide", taskId: 4, key: "k", approve: true, allowAlways: false });
	assert.deepEqual(pushDecisionMessage(push, false), { type: "push.decide", taskId: 4, key: "k", approve: false, allowAlways: false });
	assert.equal(pushDecisionMessage({ taskId: "x", key: "k" }, true), null);
	assert.equal(pushSummaryLine(push), "Push main to origin: 2 commits, 301 files (first 300 shown).");
	assert.equal(pushSummaryLine({ commitCount: 1, files: [{ status: "A", path: "a" }] }), "Push main to origin: 1 commit, 1 file.");
	assert.equal(pushSummaryLine({ commitCount: 1, files: [{ status: "A", path: "a" }], source: "truenas:/srv/work" }), "Push main to origin from truenas:/srv/work: 1 commit, 1 file.");
	assert.equal(pushSummaryLine({ commitCount: 1, files: [{ status: "A", path: "a" }], folder: "notesfolder", directory: "subrepo" }), "Push main to origin from /workspace/notesfolder/subrepo: 1 commit, 1 file.");
});

test("remote source: the card shows the host:path source and Approve pushes the remote bundle", async () => {
	const r = await run("approve", true, () => false, "main", { host: "truenas", path: "/srv/work" });
	assert.ok(r.card, "approval card shown");
	assert.equal(r.card.source, "truenas:/srv/work");
	assert.equal(r.card.tip, r.tip);
	assert.equal(git(r.origin, ["rev-parse", "main"]), r.tip, "pushed the proposed tip to origin main");
});

test("remote source: host without remotePath is refused before any card, and nothing is pushed", async () => {
	const r = await run("approve", true, () => false, "main", { host: "truenas" });
	assert.equal(r.card, undefined, "no card");
	assert.match(r.entries, /pass host and remotePath together/);
	assert.equal(git(r.origin, ["for-each-ref", "--format=%(refname)"]), "", "origin still empty");
});

test("remote source: host not enabled for the folder is refused before bundling, and nothing is pushed", async () => {
	const r = await run("approve", true, () => false, "main", { host: "truenas", path: "/srv/work" }, undefined, "", () => false);
	assert.equal(r.card, undefined, "no card");
	assert.match(r.entries, /SSH access to host 'truenas' is not enabled for this folder/);
	assert.deepEqual(r.bundleCalls, [], "the remote host was never asked to bundle");
	assert.equal(git(r.origin, ["for-each-ref", "--format=%(refname)"]), "", "origin still empty");
});

test("remote source: Allow always cannot silently push from a host the folder has not enabled", async () => {
	const r = await run("reject", true, () => true, "agent/notes-1", { host: "truenas", path: "/srv/work" }, undefined, "", () => false);
	assert.equal(r.card, undefined, "no card");
	assert.match(r.entries, /SSH access to host 'truenas' is not enabled for this folder/);
	assert.deepEqual(r.bundleCalls, [], "the remote host was never asked to bundle");
	assert.equal(git(r.origin, ["for-each-ref", "--format=%(refname)"]), "", "origin still empty");
});

test("directory: the card names the nested repo and Approve pushes its tip", async () => {
	const r = await run("approve", true, () => false, "main", undefined, "subrepo", "notesfolder");
	assert.ok(r.card, "approval card shown");
	assert.equal(r.card.directory, "subrepo");
	assert.equal(r.card.folder, "notesfolder");
	assert.equal(r.card.tip, r.tip, "the nested repo tip, not the folder root tip");
	assert.match(pushSummaryLine(r.card), /from \/workspace\/notesfolder\/subrepo/);
	assert.equal(git(r.origin, ["rev-parse", "main"]), r.tip, "pushed the nested tip to origin main");
});

test("directory: ../x is refused before any card, and nothing is pushed", async () => {
	const r = await run("approve", true, () => false, "main", undefined, "../x");
	assert.equal(r.card, undefined, "no card");
	assert.match(r.entries, /relative path inside the chat folder/);
	assert.equal(git(r.origin, ["for-each-ref", "--format=%(refname)"]), "", "origin still empty");
});

test("push: the extension default (no remoteAllowed callback) refuses a host push fail-closed", async () => {
	const r = await run("approve", true, () => false, "main", { host: "truenas", path: "/srv/work" }, undefined, "", () => true, true);
	assert.equal(r.card, undefined, "no approval card");
	assert.match(r.entries, /SSH access to host 'truenas' is not enabled for this folder/);
	assert.deepEqual(r.bundleCalls, [], "the remote host was never asked to bundle");
	assert.equal(git(r.origin, ["for-each-ref", "--format=%(refname)"]), "", "origin still empty");
});

test("push: disabling the host while the card is up discards the proposal on wake", async () => {
	let allowHost = true;
	const r = await run("approve", true, () => false, "main", { host: "truenas", path: "/srv/work" }, undefined, "", () => allowHost, false, () => {
		allowHost = false;
	});
	assert.match(r.entries, /SSH access to host 'truenas' is not enabled for this folder/);
	// propose() legitimately bundled from the host while it was enabled; the blocked wake must not push.
	assert.equal(git(r.origin, ["for-each-ref", "--format=%(refname)"]), "", "origin still empty");
	const proposalsDir = join(r.dataDir, "proposals");
	const leftovers = existsSync(proposalsDir) ? readdirSync(proposalsDir) : [];
	assert.deepEqual(leftovers, [], "the orphaned proposal was discarded on the blocked wake");
});

test("GP5 reviewer: a non-string repo is refused as malformed before proposing", async () => {
	const r = await run("approve", true, undefined, "main", undefined, undefined, "", undefined, false, undefined, { repo: 123 });
	assert.equal(r.card, undefined, "no approval card");
	assert.match(r.entries, /not an owner\/repo name or a https:\/\/github\.com\/owner\/repo address/);
	assert.equal(r.entries.includes("Pushed"), false, "nothing was pushed");
});
