// Batch B static pins + corrupt-file fallbacks for docs/BUGS-2026-12-11.md (agent_c).
// The server wiring (delegate folders, schedule cleanup on delete, WS serialisation, upload piping,
// TDZ ordering, fork folder copy) lives in src/server.ts closures that have no unit seam, so these
// pin the source shapes; the neighbouring behavioural tests cover the pure pieces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { apiKeysFile, loadApiKeys } from "../src/secrets/api-keys.ts";
import { loadConfig, proxyClientKey } from "../src/lib/config.ts";
import { SecretStore, secretsFile } from "../src/secrets/secret-store.ts";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const server = read("../src/server.ts");
const handlersChat = read("../src/ws/handlers-chat.ts");
const handlersSettings = read("../src/ws/handlers-settings.ts");
const handlersFolders = read("../src/ws/handlers-folders.ts");
const handlersSystem = read("../src/ws/handlers-system.ts");
const bootstrap = read("../src/bootstrap.ts");
const voiceChatsSrc = read("../src/chats/voice-chats.ts");
const harness = read("../src/agent/harness.ts");
const config = read("../src/lib/config.ts");
const runnerServer = read("../runner/server.ts");

test("BUG-01: a delegate child is stored under the parent's effective folder; a folderless parent's folder is chat-<parentId>", () => {
	assert.match(server, /const eff = effectiveFolderOf\(parentId\)/);
	assert.match(server, /chatFolders\[childId\] = eff/);
	assert.doesNotMatch(server, /chatFolders\[childId\] = folderOf\(parentId\)/);
	assert.match(server, /chatFolders\[String\(id\)\] \?\? defaultFolderFor\(id\)/, "a chat with no folder-map entry falls back to its deterministic chat-<id> folder");
	assert.match(server, /function knownFolders[\s\S]{0,400}isUnfiledFolderName/, "knownFolders excludes unfiled chat-<id> folders");
	assert.match(server, /!isUnfiledFolderName\(f\) && !isReservedFolderName\(f\)/, "knownFolders excludes reserved names too");
	// PR2-4 flip: the six dialog guards moved to src/ws/handlers-folders.ts as
	// !socket.chatUsesFolder(folder); count both receiver forms. Invariant unchanged.
	assert.ok([...(server + handlersFolders).matchAll(/!(socket\.)?chatUsesFolder\(folder\)/g)].length >= 6, "every folder-use guard goes through chatUsesFolder");
});

test("BUG-05: the harness grant check uses the chat's effective folder, with no workspace-root fallback", () => {
	assert.match(harness, /hasGrantForFolder\(loadGrants\(config\.dataDir\), folderOf\(conversationId\)/, "the check resolves the chat's effective folder (chat-<id> for a folderless chat)");
});

test("BUG-07: deleting a chat or a folder removes its schedules", () => {
	// PR2-2 flip: chat delete moved to src/ws/handlers-chat.ts (socket.removeSchedulesFor).
	// PR2-4 flip: folder delete moved to src/ws/handlers-folders.ts (socket.removeSchedulesFor);
	// the definition stays in src/server.ts. Invariant unchanged.
	assert.ok([...(server + handlersChat + handlersFolders).matchAll(/removeSchedulesFor\(/g)].length >= 3, "definition + chat delete + folder delete");
	assert.match(handlersChat, /removeSchedulesFor\(new Set\(\[id\]\)\)/);
	assert.match(handlersFolders, /removeSchedulesFor\(new Set\(plan\.chatIds\)\)/);
});

test("BUG-H (2026-12-15): chat delete and folder delete prune both per-chat maps; startup prunes after the chatActivity load", () => {
	// PR2-2 flip: chat delete call site moved to src/ws/handlers-chat.ts (same call text).
	// PR2-4 flip: folder delete call site moved to src/ws/handlers-folders.ts (same call text).
	// Invariant unchanged.
	assert.ok([...(server + handlersChat + handlersFolders).matchAll(/pruneChatMapsFor\(ctx,/g)].length >= 2, "chat delete + folder delete call sites");
	// F5-2 flip: pruneChatMapsFor moved to src/bootstrap.ts as a ctx-parameterized export (body unchanged,
	// unit-tested with a fake ctx in tests/bootstrap.test.ts); the delete-site pruning invariant is unchanged.
	assert.match(handlersChat, /pruneChatMapsFor\(ctx, new Set\(\[String\(id\)\]\)\)/);
	assert.match(handlersFolders, /pruneChatMapsFor\(ctx, new Set\(plan\.chatIds\.map\(\(chatId\) => String\(chatId\)\)\)\)/);
	assert.match(bootstrap, /export function pruneChatMapsFor\(ctx: OpenedAppContext, chatIds: Set<string>\): void/);
	assert.match(bootstrap, /removeChatActivity\(chatActivity, chatIds\)/);
	assert.match(bootstrap, /removeSubagentParents\(subagentParents, chatIds\)/);
	// Startup prune: anchored right after the chatActivity load (:681 area), i.e. after openHarness
	// has run the resume closures, fail-open via its own try/catch log line.
	// B4b flip: the startup load now passes the shared backend explicitly, so pin the new call form.
	// F5-2 flip: the chatActivity load moved to bootstrapPostHarness (src/bootstrap.ts) and the prune
	// stays server-side after applyChat(root); pin the runtime order (load inside the post stage,
	// prune after applyChat) instead of text adjacency. Invariant unchanged: prune after load.
	const loadAt = bootstrap.indexOf("loadChatActivity(config.dataDir, backend)");
	const pruneAt = server.indexOf("pruneChatActivity(chatActivity, known)");
	assert.ok(loadAt > 0, "chatActivity loads in bootstrapPostHarness (src/bootstrap.ts)");
	assert.ok(server.indexOf("await bootstrapPostHarness(") > server.indexOf("await openHarness("), "bootstrapPostHarness runs after openHarness");
	assert.ok(pruneAt > server.indexOf("await applyChat(root, root.id)"), "startup prune runs after applyChat(root), hence after the chatActivity load, so no onChildCreated race");
	assert.match(server, /pruneSubagentParents\(subagentParents, known\)/);
	assert.match(server, /chat map startup prune failed/);
});

test("BUG-08: upload pipes the request into the size limiter (no stream/pipeline misuse)", () => {
	assert.match(server, /req\.pipe\(limit\.stream\)/);
	assert.doesNotMatch(server, /pipeline\(req, limit\.stream/);
	assert.doesNotMatch(server, /node:stream\/promises/);
});

test("BUG-10: one socket's messages are handled serially and stale watch callbacks are dropped", () => {
	assert.match(server, /messageQueue = messageQueue\.then\(\(\) => handleMessage\(raw\)\)/);
	// Arch C3b flip: the per-socket stale-watch guard collapsed into the shared registry's
	// generation guard (late callbacks dropped; behaviourally pinned in
	// tests/shared-chat-watch.test.ts), plus the start adapter's stopped flag in server.ts.
	assert.match(server, /sharedChatWatches\.acquire\(/);
	assert.match(server, /if \(stopped\) return;/);
});

test("BUG-13: a missing provider stays undefined so callers can fall back", () => {
	assert.match(server, /function providerOfMsg\(v: unknown\): string \| undefined/);
	// F5-2 flip: the reviewer fallback reads ctx.settings directly (no local snapshot alias).
	// PR2-3 flip: review/settings handlers moved to src/ws/handlers-settings.ts (socket. receivers);
	// definition stays in src/server.ts. PR2-5 flip: auth-set/auth-clear moved to
	// src/ws/handlers-system.ts (socket.providerOfMsg). Invariant unchanged.
	assert.match(handlersSettings, /providerOfMsg\(msg\.reviewerProvider\) \?\? providerOf\(ctx\.settings\)/);
	assert.equal([...(server + handlersSettings + handlersSystem).matchAll(/providerOfMsg\(msg\.provider\) \?\? "anthropic"/g)].length, 3, "settings/auth-set/auth-clear keep the historical anthropic default for an omitted provider");
});

test("BUG-14: voice chats load through a guarded loader, not a bare parse at startup", () => {
	// Loader extracted verbatim to src/chats/voice-chats.ts (consistency PR1-2); server.ts still calls it at startup.
	// B4c flip: the file-path loader is now loadVoiceChatsLegacy (migration only); the public
	// loader takes (dataDir, backend?) and the server passes its shared backend explicitly.
	// F5-2 flip: the startup load moved to bootstrapPostHarness (src/bootstrap.ts); pin targets bootstrap.ts.
	assert.match(voiceChatsSrc, /export function loadVoiceChatsLegacy\(file: string\)/);
	assert.match(voiceChatsSrc, /export function loadVoiceChats\(dataDir: string, backend\?: ChatStateBackend\)/);
	assert.match(bootstrap, /= loadVoiceChats\(config\.dataDir, backend\)/);
});

test("Arch B4c/B6b ordering: backend < migrateFolderlessChats < retire < chatFolders < openHarness", () => {
	// F5-1 flip: the stages moved verbatim to bootstrapPreHarness (src/bootstrap.ts), so the
	// indexOf targets read bootstrap.ts; the ordering invariants are unchanged. The final leg
	// (chatFolders before openHarness) becomes a server call-site order assertion.
	const backendAt = bootstrap.indexOf("sharedChatStateBackend(config.dataDir)");
	const migrateAt = bootstrap.indexOf("migrateFolderlessChats(");
	const retireAt = bootstrap.indexOf("retireChatStateLegacy(config.dataDir");
	const foldersAt = bootstrap.indexOf("const chatFolders");
	const bootAt = server.indexOf("await bootstrapPreHarness(");
	const openAt = server.indexOf("await openHarness(");
	assert.ok(backendAt > 0 && migrateAt > backendAt, "backend is opened+migrated before folder-migration runs (Option B)");
	assert.ok(retireAt > migrateAt && foldersAt > retireAt, "B6b: retirement runs only after folder-migration consumed raw candidates, before chatFolders load");
	assert.ok(foldersAt > migrateAt, "chatFolders load after migration inside bootstrapPreHarness (BUG-19)");
	assert.ok(bootAt > 0 && openAt > bootAt, "server awaits bootstrapPreHarness before openHarness, so the chatFolders load precedes it (BUG-19)");
});

test("BUG-19: chatFolders and workspaceConfigs are loaded before openHarness runs", () => {
	// F5-1 flip: the loads moved to bootstrapPreHarness (src/bootstrap.ts); server aliases bind
	// them from pre immediately after the awaited bootstrap call and before openHarness, so the
	// invariant (constructed before resume closures can run) is unchanged.
	const openAt = server.indexOf("await openHarness(");
	const bootAt = server.indexOf("await bootstrapPreHarness(");
	assert.ok(openAt > 0 && bootAt > 0 && bootAt < openAt, "bootstrapPreHarness is awaited before openHarness runs");
	for (const decl of ["const chatFolders", "const workspaceConfigs"]) {
		const at = bootstrap.indexOf(decl);
		assert.ok(at > 0, `${decl} must be constructed inside bootstrapPreHarness`);
		const aliasAt = server.indexOf(`${decl} = pre.`);
		assert.ok(aliasAt > bootAt && aliasAt < openAt, `${decl} alias must be bound before openHarness closures can run`);
	}
});

test("BUG-20: forking a folderless chat shares the parent's chat-<id> folder instead of copying it", () => {
	// PR2-2 flip: fork moved to src/ws/handlers-chat.ts (ctx/socket receivers); same invariant.
	assert.match(handlersChat, /chatFolders\[String\(fork\.id\)\] = socket\.folderOf\(socket\.active\.id\)/, "the fork is recorded in its parent's effective folder");
	assert.doesNotMatch(server, /copyFolderOnRunner\(/, "no folder copy on the runner: the same files are already there");
	assert.doesNotMatch(handlersChat, /copyFolderOnRunner\(/, "no folder copy on the runner: the same files are already there");
});

// BUG-21 pin amended deliberately (Report 3 bug 5): the old behaviour trusted X-Forwarded-For from ANY
// peer whenever TRUST_PROXY=1, so with the app port published a direct client could rotate the header
// and mint a fresh login bucket per attempt. XFF is now believed only from TRUSTED_PROXY_CIDRS peers.
test("BUG-21 (amended, Report 3 bug 5): TRUST_PROXY=1 keys the limiter on XFF only from trusted-proxy peers", () => {
	assert.match(config, /env\.TRUST_PROXY === "1"/);
	assert.match(config, /env\.TRUSTED_PROXY_CIDRS/);
	assert.match(server, /config\.trustedProxyCidrs/);
	assert.match(server, /proxyClientKey/);
	assert.match(server, /x-forwarded-for/);

	const keyFor = (env: Record<string, string>, forwardedFor: string | undefined, peer: string | undefined) => {
		const cfg = loadConfig(env);
		return proxyClientKey({ trustProxy: cfg.trustProxy, trustedProxyCidrs: cfg.trustedProxyCidrs, forwardedFor, peer });
	};
	const trusted = { TRUST_PROXY: "1", TRUSTED_PROXY_CIDRS: "172.18.0.0/16" };

	// Trusted peer (Caddy on the edge network) + XFF -> the LAST entry is the key: Caddy appends the
	// address it saw, so a client-supplied first entry is spoofable through the proxy (review M1).
	assert.equal(keyFor(trusted, "203.0.113.9, 172.18.0.2", "172.18.0.2"), "172.18.0.2");
	assert.equal(keyFor(trusted, "spoofed-by-client, 203.0.113.9", "172.18.0.2"), "203.0.113.9");
	// Bare-IP entry, and an IPv4-mapped IPv6 socket peer, match the IPv4 range/entry too.
	assert.equal(keyFor({ TRUST_PROXY: "1", TRUSTED_PROXY_CIDRS: "172.18.0.2" }, "203.0.113.9", "::ffff:172.18.0.2"), "203.0.113.9");
	// IPv6 CIDR peer.
	assert.equal(keyFor({ TRUST_PROXY: "1", TRUSTED_PROXY_CIDRS: "fd00::/8" }, "203.0.113.9", "fd00::5"), "203.0.113.9");
	// Untrusted peer + spoofed rotating XFF -> always the socket IP, i.e. one shared bucket.
	const spoofA = keyFor(trusted, "198.51.100.1", "192.0.2.10");
	const spoofB = keyFor(trusted, "198.51.100.2", "192.0.2.10");
	assert.equal(spoofA, "192.0.2.10");
	assert.equal(spoofB, spoofA, "rotating XFF from an untrusted peer cannot mint a fresh bucket");
	// TRUST_PROXY=1 with an empty CIDR list -> socket IP (fail-safe shared bucket behind the proxy).
	assert.equal(keyFor({ TRUST_PROXY: "1" }, "203.0.113.9", "172.18.0.2"), "172.18.0.2");
	assert.equal(keyFor({ TRUST_PROXY: "1", TRUSTED_PROXY_CIDRS: "" }, "203.0.113.9", "172.18.0.2"), "172.18.0.2");
	// Trust off keeps the old socket-IP behaviour even for a listed peer.
	assert.equal(keyFor({ TRUSTED_PROXY_CIDRS: "172.18.0.0/16" }, "203.0.113.9", "172.18.0.2"), "172.18.0.2");
	// Invalid entries are ignored (never widen trust); a valid entry alongside them still works.
	assert.equal(keyFor({ TRUST_PROXY: "1", TRUSTED_PROXY_CIDRS: "garbage,999.0.0.0/8,172.18.0.0/99" }, "203.0.113.9", "172.18.0.2"), "172.18.0.2");
	assert.equal(keyFor({ TRUST_PROXY: "1", TRUSTED_PROXY_CIDRS: "garbage,172.18.0.0/16" }, "203.0.113.9", "172.18.0.2"), "203.0.113.9");
});

test("BUG-14: a corrupt api-keys file loads as no keys instead of throwing per request", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-apikeys-"));
	writeFileSync(apiKeysFile(dir), "{not json");
	assert.deepEqual(loadApiKeys(dir), []);
	writeFileSync(apiKeysFile(dir), JSON.stringify({ a: 1 }));
	assert.deepEqual(loadApiKeys(dir), []);
	assert.deepEqual(loadApiKeys(mkdtempSync(join(tmpdir(), "pdw-apikeys-"))), []);
});

test("BUG-14: a corrupt secrets file starts an empty store; an unknown version still fails closed", () => {
	const key = randomBytes(32);
	const dir = mkdtempSync(join(tmpdir(), "pdw-secrets-corrupt-"));
	writeFileSync(secretsFile(dir), "{half written");
	const store = new SecretStore(dir, key);
	assert.deepEqual(store.list(), []);
	assert.equal(store.has("github_repo_token"), false);
	writeFileSync(secretsFile(dir), JSON.stringify({ version: 2, secrets: {} }));
	assert.throws(() => new SecretStore(dir, key), /unknown format/);
});

test("PR3-5: ws-request.js is served (PUBLIC_FILES) and checkJs-scoped (tsconfig.public.json)", () => {
	// PR7-1 flip: PUBLIC_FILES is built from disk at startup; served-ness is pinned behaviourally in tests/static-files.test.ts (same-strength central coverage).
	const cfg = JSON.parse(read("../tsconfig.public.json")) as { compilerOptions: { checkJs?: boolean }; include?: string[] };
	assert.equal(cfg.compilerOptions.checkJs, true, "checkJs is on for the public config");
	assert.deepEqual(cfg.include, ["public/ws-request.js"], "the STRICT public config stays scoped to ws-request.js only");
	// PR7-6 flip (same-strength): the rest of public/ is gated by a second, strict-off config.
	// CJ3 flip (same-strength): app.js joined the loose gate after CJ1/CJ2 typed-DOM casts took the
	// loose+app.js probe from 237 errors to 0; ws-request.js stays in the strict config only.
	const loose = JSON.parse(read("../tsconfig.public-loose.json")) as { compilerOptions: { checkJs?: boolean; strict?: boolean }; include?: string[]; exclude?: string[] };
	assert.equal(loose.compilerOptions.checkJs, true, "loose config runs checkJs");
	assert.equal(loose.compilerOptions.strict, false, "loose config is strict-off (ws-request keeps the strict config)");
	// V0-1 flip (same-strength): the extracted public/voice/ factories join the loose gate with the helpers.
	assert.deepEqual(loose.include, ["public/*.js", "public/views/*.js", "public/voice/*.js"], "loose config covers helpers + views + voice + state/api/login");
	for (const ex of ["public/ws-request.js", "public/vendor"]) assert.ok(loose.exclude?.includes(ex), `${ex} excluded from the loose gate`);
	assert.ok(!loose.exclude?.includes("public/app.js"), "app.js is inside the loose gate (CJ3 flip)");
	const pkg = JSON.parse(read("../package.json")) as { scripts: Record<string, string> };
	assert.ok(pkg.scripts.typecheck.includes("tsconfig.public.json"), "npm run typecheck runs the public checkJs pass");
	assert.ok(pkg.scripts.typecheck.includes("tsconfig.public-loose.json"), "npm run typecheck runs the loose public checkJs pass");
	// PR7-6 regression pin: the appState container initializer must not reference the bare pre-split let
	// (ReferenceError on browser load; found by the checkJs probe, TS2304).
	const stateJs = read("../public/state.js");
	assert.match(stateJs, /const savedLastChatId = readSavedLastChat\(\);/, "saved last-chat id hoisted above the container");
	assert.match(stateJs, /pendingRestoreId: savedLastChatId,\s*restorePending: savedLastChatId !== null,/, "both restore keys derive from the hoisted local");
	assert.doesNotMatch(stateJs, /restorePending: pendingRestoreId/, "no bare identifier inside the container literal");
});

test("PR3-4: handlers send failures via sendResult and the refusal factory returns a result", () => {
	const sources = [server, handlersChat, handlersSettings, handlersFolders, handlersSystem, read("../src/ws/handlers-schedules.ts"), read("../src/ws/handlers-interactions.ts"), read("../src/ws/handlers-secrets.ts")];
	const conversions = sources.reduce((n, s) => n + (s.match(/sendResult\(socket/g) || []).length, 0);
	assert.ok(conversions >= 80, "every handler failure family converted to sendResult (" + conversions + " sites)");
	assert.ok(server.includes('({ type: "result", ok: false, reauth: true, error:'), "reauthRefusal returns the unified result shape");
	assert.ok(server.includes('send({ type: "result", ok: false, error: publicError(error) })'), "the per-socket queue catch answers a result");
});
