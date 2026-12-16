// Deleting a chat end to end: the real app server (child process) over WebSocket. A deleted chat is hidden from
// the sidebar, the open socket moves to another visible chat, the main chat cannot be deleted, and the hidden set
// survives a restart. No model calls: chats are created with "new" and nothing is submitted.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { freePort } from "./helpers/free-port.ts";
import { chatStateDbPath, openChatStateBackend } from "../src/chats/chat-state-db.ts";

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TOKEN = "d".repeat(40);
let child: ChildProcess;
let root = "";
let dataDir = "";
let ws: WebSocket;
let messages: Record<string, any>[] = [];

function start(): Promise<ChildProcess> {
	const proc = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
		cwd: join(import.meta.dirname, ".."),
		env: {
			...process.env, HOST: "127.0.0.1", PORT: String(PORT), DATA_DIR: dataDir,
			ANTHROPIC_API_KEY_FILE: join(root, "key"), APP_TOKEN_FILE: join(root, "token"), RUNNER_TOKEN_FILE: join(root, "runner_token"), MASTER_KEY_FILE: join(root, "master_key"), RUNNER_URL: "http://127.0.0.1:9",
		},
		stdio: ["ignore", "pipe", "pipe"],
	});
	return new Promise((resolve, reject) => {
		let out = "";
		proc.stdout!.on("data", (d) => { out += d; if (out.includes("listening")) resolve(proc); });
		proc.stderr!.on("data", (d) => { out += d; });
		proc.on("exit", () => reject(new Error("server exited: " + out)));
	});
}

// Waits for a killed child to actually exit (releasing its port/SQLite) before a same-port
// respawn, instead of a fixed sleep that may be too short on a loaded CI runner. Resolves
// immediately if the child already exited; fails if it never exits within 10s.
async function waitForExit(proc: ChildProcess): Promise<void> {
	if (proc.exitCode !== null || proc.signalCode !== null) return;
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("server child did not exit within 10s after kill()")), 10_000);
		proc.once("exit", () => { clearTimeout(timer); resolve(); });
	});
}

async function connect(): Promise<void> {
	const r = await fetch(`${BASE}/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: TOKEN }), redirect: "manual" });
	const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	assert.ok(cookie, "login cookie");
	ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, { headers: { cookie, origin: BASE } });
	await new Promise<void>((resolve, reject) => { ws.on("open", () => resolve()); ws.on("error", reject); });
	ws.on("message", (d) => messages.push(JSON.parse(String(d))));
}

before(async () => {
	root = mkdtempSync(join(tmpdir(), "pdw-delete-"));
	dataDir = join(root, "data");
	writeFileSync(join(root, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(root, "token"), TOKEN + "\n");
	writeFileSync(join(root, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(root, "master_key"), "ab".repeat(32) + "\n");
	child = await start();
	await connect();
});

after(() => { ws?.close(); child?.kill(); });

// Waits for the first message of a type (from messages received so far, or the next ones), removing it from the queue.
async function take(type: string, ms = 10_000): Promise<Record<string, any>> {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const i = messages.findIndex((m) => m.type === type);
		if (i >= 0) return messages.splice(i, 1)[0];
		await new Promise((r) => setTimeout(r, 20));
	}
	throw new Error("no " + type);
}

// Sends one message and waits for the reply of the given type.
// Drops messages already queued, so the reply read is the one to this request (the server also pushes unrelated lists).
async function ask(payload: Record<string, unknown>, type: string): Promise<Record<string, any>> {
	messages = [];
	ws.send(JSON.stringify(payload));
	return take(type);
}

// Sends one message and waits for a "chats" list that no longer contains absentId. The server also broadcasts
// chats lists for other events, so the first list after a delete can be a stale broadcast from the preceding
// "new" (still in flight when the queue was cleared) that still shows the deleted chat.
async function askChatsWithout(payload: Record<string, unknown>, absentId: string): Promise<Record<string, any>> {
	messages = [];
	ws.send(JSON.stringify(payload));
	for (let i = 0; i < 20; i++) {
		const list = await take("chats", 5000);
		if (!list.chats.some((c: any) => String(c.id) === String(absentId))) return list;
	}
	throw new Error("no chats list without " + absentId);
}

// B4b flip: chatActivity/subagentParents persist as SQLite backend rows now, not legacy JSON
// files, so read them via a fresh test-opened backend closed in finally (never the
// test-process shared backend, which would open/manage a second handle in this process).
function savedChatActivity(): Record<string, any> {
	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		return Object.fromEntries(backend.loadKind("chatActivity"));
	} finally {
		backend.close();
	}
}

function savedSubagentParents(): Record<string, any> {
	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		return Object.fromEntries(backend.loadKind("subagentParents"));
	} finally {
		backend.close();
	}
}

function savedHiddenChats(): string[] {
	// B4a flip: hiddenChats persist as SQLite backend rows now, not in hidden-chats.json, so read them via a test-opened backend.
	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		return [...backend.loadKind("hiddenChats")].filter(([key, value]) => /^\d+$/.test(key) && value === true).map(([key]) => key);
	} finally {
		backend.close();
	}
}

// B5a flip: titles/chatInstructions/chatFolders/voiceChats also persist as SQLite backend
// rows now, so read them via fresh test-opened backends (closed in finally), exactly like
// savedHiddenChats above.
function savedTitles(): Record<string, any> {
	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		return Object.fromEntries(backend.loadKind("titles"));
	} finally {
		backend.close();
	}
}

function savedChatInstructions(): Record<string, any> {
	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		return Object.fromEntries(backend.loadKind("chatInstructions"));
	} finally {
		backend.close();
	}
}

function savedChatFolders(): Record<string, any> {
	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		return Object.fromEntries(backend.loadKind("chatFolders"));
	} finally {
		backend.close();
	}
}

function savedVoiceChats(): Record<string, any> {
	const backend = openChatStateBackend(chatStateDbPath(dataDir));
	try {
		return Object.fromEntries(backend.loadKind("voiceChats"));
	} finally {
		backend.close();
	}
}

test("the sidebar starts with the main chat, and it says which chat is main", async () => {
	const list = await ask({ type: "list" }, "chats");
	assert.equal(list.chats.length, 1);
	assert.equal(list.mainId, list.chats[0].id);
});

test("a new chat can be deleted; it leaves the sidebar and the socket moves to the main chat", async () => {
	const created = await ask({ type: "new" }, "open");
	const newId = created.conversationId;
	const deleted = await askChatsWithout({ type: "delete", conversationId: newId }, newId);
	assert.equal(deleted.chats.some((c: any) => c.id === newId), false, "deleted chat is gone from the list");
	assert.equal(deleted.chats.length, 1);
	const moved = await take("open");
	assert.equal(moved.conversationId, deleted.mainId, "socket moved to the main chat");
});

test("the main chat cannot be deleted", async () => {
	const list = await ask({ type: "list" }, "chats");
	const err = await ask({ type: "delete", conversationId: list.mainId }, "result");
	assert.match(String(err.error), /main chat cannot be deleted/);
	assert.equal((await ask({ type: "list" }, "chats")).chats.length, 1);
});

test("a bad chat id is refused", async () => {
	const err = await ask({ type: "delete", conversationId: "../x" }, "result");
	assert.match(String(err.error), /Chat not found/);
});

test("deleting the open chat moves the socket to a visible chat", async () => {
	const created = await ask({ type: "new" }, "open");
	const list = await ask({ type: "delete", conversationId: created.conversationId }, "chats");
	const landed = await take("open");
	assert.ok(list.chats.some((c: any) => c.id === landed.conversationId), "socket is on a visible chat");
});

test("deleting a chat prunes its chat-activity entry but keeps a live chat's (bug H)", async () => {
	const live = await ask({ type: "new" }, "open");
	const liveId = String(live.conversationId);
	const doomed = await ask({ type: "new" }, "open");
	const doomedId = String(doomed.conversationId);
	assert.notEqual(doomedId, liveId);
	await askChatsWithout({ type: "delete", conversationId: doomedId }, doomedId);
	// The delete path saves the pruned map immediately; poll briefly in case the chats list read
	// raced a broadcast, then pin the backend rows.
	// B4b flip: reads go through a fresh test-opened backend (savedChatActivity), not chat-activity.json.
	let activity: Record<string, any> = {};
	for (let i = 0; i < 50; i++) {
		activity = savedChatActivity();
		if (!(doomedId in activity)) break;
		await new Promise((r) => setTimeout(r, 100));
	}
	assert.equal(activity[doomedId], undefined, "deleted chat's activity entry is pruned from the chatActivity backend rows");
	assert.equal(typeof activity[liveId], "number", "a live chat's activity entry survives the delete");
	// Cleanup: delete the live chat too, leaving only the main chat for the tests below.
	await askChatsWithout({ type: "delete", conversationId: liveId }, liveId);
});

test("hidden chats stay hidden after a restart", async () => {
	const before = await ask({ type: "list" }, "chats");
	const hidden = savedHiddenChats();
	assert.ok(hidden.length >= 2, "two chats were hidden");
	ws.close();
	child.kill();
	await waitForExit(child);
	messages = [];
	child = await start();
	await connect();
	const again = await ask({ type: "list" }, "chats");
	assert.deepEqual(again.chats.map((c: any) => c.id), before.chats.map((c: any) => c.id));
	for (const id of hidden) assert.equal(again.chats.some((c: any) => String(c.id) === id), false);
});

test("startup prune drops hard-gone ids but keeps hidden ones; deleting a hidden parent is key-only for subagent parents (bug H)", async () => {
	const before = await ask({ type: "list" }, "chats");
	const mainId = String(before.mainId);
	const survivor = await ask({ type: "new" }, "open");
	const survivorId = String(survivor.conversationId);
	const hiddenId = String(savedHiddenChats().sort().at(-1));
	assert.ok(hiddenId && hiddenId !== survivorId && hiddenId !== mainId, "a previously deleted (soft-hidden) chat id to seed with");
	// Restart with both per-chat stores seeded against ids that are known after the restart
	// (the hidden parent is still a conversation record; only the bogus id is hard-gone).
	ws.close();
	child.kill();
	await waitForExit(child);
	// B4b flip: this dir's migration meta is already sealed (the server opened+migrated the
	// backend at first startup, before the earlier restart), so writing the legacy JSON files
	// here would be ignored on restart (DB wins per kind). Seed via a fresh test-opened backend
	// instead — replaceKind both kinds (closed before the restart) exactly as the file writes did.
	{
		const backend = openChatStateBackend(chatStateDbPath(dataDir));
		try {
			backend.replaceKind("subagentParents", new Map<string, unknown>([
				[hiddenId, { role: "oracle", parentId: mainId }],
				[survivorId, { role: "researcher", parentId: hiddenId }],
			]));
			backend.replaceKind("chatActivity", new Map<string, unknown>([
				[hiddenId, 111],
				[survivorId, 222],
				["999999", 333],
			]));
		} finally {
			backend.close();
		}
	}
	messages = [];
	child = await start();
	await connect();
	const after = await ask({ type: "list" }, "chats");
	assert.ok(after.chats.some((c: any) => String(c.id) === survivorId), "survivor chat is visible after the restart");
	// B4b flip: startup-prune results are read from the backend rows via fresh test-opened
	// backends, not from chat-activity.json / subagent-parents.json.
	let activity = savedChatActivity();
	assert.equal(activity["999999"], undefined, "startup prune drops the hard-gone id from the chatActivity backend rows");
	assert.equal(activity[hiddenId], 111, "startup prune keeps a hidden (but still existing) chat's activity entry");
	assert.equal(activity[survivorId], 222);
	let parents = savedSubagentParents();
	assert.deepEqual(parents[hiddenId], { role: "oracle", parentId: mainId }, "startup prune keeps the hidden parent's own entry");
	assert.deepEqual(parents[survivorId], { role: "researcher", parentId: hiddenId });
	// Deleting the hidden parent must be KEY-ONLY: its own entries go from both stores, but the
	// surviving child's subagent entry (parentId = the deleted chat) stays intact.
	await askChatsWithout({ type: "delete", conversationId: hiddenId }, hiddenId);
	for (let i = 0; i < 50; i++) {
		parents = savedSubagentParents();
		activity = savedChatActivity();
		if (!(hiddenId in parents) && !(hiddenId in activity)) break;
		await new Promise((r) => setTimeout(r, 100));
	}
	assert.equal(parents[hiddenId], undefined, "deleted chat's own subagent-parents key is gone");
	assert.deepEqual(parents[survivorId], { role: "researcher", parentId: hiddenId }, "key-only: the surviving child's entry still points at the soft-hidden parent");
	assert.equal(activity[hiddenId], undefined, "deleted chat's activity entry is gone");
	assert.equal(typeof activity[survivorId], "number", "survivor's activity entry remains");
});

test("B5a: deleting a chat prunes every server-held map so whole-map saves cannot resurrect it", async () => {
	const live = await ask({ type: "new" }, "open");
	const liveId = String(live.conversationId);
	const doomed = await ask({ type: "new" }, "open");
	const doomedId = String(doomed.conversationId);
	assert.notEqual(doomedId, liveId);
	ws.close();
	child.kill();
	await waitForExit(child);
	// B5a: seed backend rows for both chats via a fresh test-opened backend (closed before
	// the restart), exactly as the restart test above seeds activity/parents: this dir
	// migration meta is already sealed, so legacy JSON writes would be ignored on restart.
	{
		const backend = openChatStateBackend(chatStateDbPath(dataDir));
		try {
			backend.replaceKind("titles", new Map<string, unknown>([
				[liveId, "B5a live"],
				[doomedId, "B5a doomed"],
			]));
			backend.replaceKind("chatInstructions", new Map<string, unknown>([
				[liveId, "live instructions seed"],
				[doomedId, "doomed instructions seed"],
			]));
			backend.replaceKind("chatFolders", new Map<string, unknown>([
				[liveId, "b5a-live-folder"],
				[doomedId, "b5a-doomed-folder"],
			]));
			backend.replaceKind("voiceChats", new Map<string, unknown>([
				["b5a-live-folder", liveId],
				["b5a-doomed-folder", doomedId],
			]));
			backend.replaceKind("chatActivity", new Map<string, unknown>([
				[liveId, 111],
				[doomedId, 222],
			]));
		} finally {
			backend.close();
		}
	}
	messages = [];
	child = await start();
	await connect();
	const deletedList = await askChatsWithout({ type: "delete", conversationId: doomedId }, doomedId);
	assert.ok(deletedList.chats.some((c: any) => String(c.id) === liveId), "live chat still listed after the restart and delete");
	// Trigger whole-map saves that would resurrect the doomed rows from the server-held maps
	// if prune had left them there: "new" saves titles and chatFolders whole and stamps
	// activity (the debounced ~1s whole-map activity save), and a chat-instructions set on
	// the live chat saves chatInstructions whole.
	const fresh = await ask({ type: "new" }, "open");
	const freshId = String(fresh.conversationId);
	await ask({ type: "open", conversationId: liveId }, "open");
	await ask({ type: "chat-instructions", text: "live instructions updated" }, "chat-instructions");
	// Poll past the 1s activity debounce: the fresh chat activity stamp only lands in the
	// backend rows once that debounced whole-map save has flushed.
	let activity: Record<string, any> = {};
	for (let i = 0; i < 50; i++) {
		activity = savedChatActivity();
		if (typeof activity[freshId] === "number") break;
		await new Promise((r) => setTimeout(r, 100));
	}
	assert.equal(typeof activity[freshId], "number", "debounced activity save flushed within the poll bound");
	assert.equal(activity[doomedId], undefined, "doomed chat activity entry gone and not resurrected by the debounced save");
	assert.equal(typeof activity[liveId], "number", "live chat activity entry survives");
	const titles = savedTitles();
	assert.equal(titles[doomedId], undefined, "doomed title gone and not resurrected by the new-chat whole-map save");
	assert.equal(titles[liveId], "B5a live", "live title survives");
	const instructions = savedChatInstructions();
	assert.equal(instructions[doomedId], undefined, "doomed instructions gone and not resurrected by the live instructions save");
	assert.equal(instructions[liveId], "live instructions updated", "live instructions save landed");
	const folders = savedChatFolders();
	assert.equal(folders[doomedId], undefined, "doomed folder entry gone and not resurrected by the new-chat whole-map save");
	assert.equal(folders[liveId], "b5a-live-folder", "live folder entry survives");
	const voiceValues = Object.values(savedVoiceChats());
	assert.equal(voiceValues.includes(doomedId), false, "doomed voice entry pruned by value");
	assert.equal(voiceValues.includes(liveId), true, "live voice entry survives");
	assert.ok(savedHiddenChats().includes(doomedId), "hiddenChats tombstone retained for the doomed chat");
});
