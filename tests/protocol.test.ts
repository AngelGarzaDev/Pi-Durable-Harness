// Arch F1: ClientMessage (and ScheduleTiming, which its schedule-add variant carries) live once
// in shared/protocol.ts (zero imports, no src/ dependency). src/server.ts imports the type only;
// src/chats/schedule.ts imports + re-exports ScheduleTiming so existing importers keep working.
// The pre-move union had 65 members; the 'build' variant is excluded (a server reply, F2
// ServerMessage will carry it), leaving 64 client discriminants. Source pin only - wire behaviour
// is covered by the WS suites.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const protocol = readFileSync(join(root, "shared", "protocol.ts"), "utf8");
const server = readFileSync(join(root, "src", "server.ts"), "utf8");
const schedule = readFileSync(join(root, "src", "chats", "schedule.ts"), "utf8");

// Slice the ClientMessage block: from its export to the next top-level export (or EOF).
const start = protocol.indexOf("export type ClientMessage");
assert.ok(start >= 0, "shared/protocol.ts must export type ClientMessage");
const nextExport = protocol.indexOf("\n\nexport ", start + 1);
const block = (nextExport >= 0 ? protocol.slice(start, nextExport) : protocol.slice(start)).trimEnd();
const discriminants = [...block.matchAll(/type:\s*"([^"]+)"/g)].map((m) => m[1]);

// Arch E2 flip (deliberate, same strength): +chat.resync (client gap on view patches asks for a full resync); counts 64 -> 65 in this file.
// PLAN LE1 flip (deliberate, same strength): +chat.earlier (load-earlier paging past the watch window); counts 65 -> 66 in this file.
// PLAN MK2 flip (deliberate, same strength): +mcp.test (Settings connection test); counts 66 -> 67 in this file.
// PLAN GP3 flip (deliberate, same strength): +settings.github-pair, +settings.github-unpair, +github.test (repo-key pairing); counts 67 -> 70 in this file.
// V0-2 flip (deliberate, same strength): -voice.stt and -voice.tts moved to /ws/voice (VoiceClientMessage); counts 70 -> 68 in this file.
// SEARCH-SETTINGS flip (deliberate, same strength): +search.set, +search.key, +search.key-remove (search engine settings page; born canonical, no legacy aliases); counts 68 -> 71 in this file.
// PROV1 flip (deliberate, same strength): +providers.set, +providers.remove, +providers.test (custom OpenAI-compatible providers; born canonical, no legacy aliases); counts 71 -> 74 in this file.
// CHAT-REORDER flip (deliberate, same strength): +chat.order (drag chats within a folder; born canonical, no legacy alias); counts 74 -> 75 in this file.
// TOOL-LOSS Card 3 flip (deliberate, same strength): +enforcement.unlock (owner unlock of a context-enforcement lock; born canonical, no legacy alias); counts 75 -> 76 in this file.
// CHAT-RENAME flip (deliberate, same strength): +chat.rename (rename a chat from the header; born canonical, no legacy alias); counts 76 -> 77 in this file.
test("protocol: ClientMessage has exactly 77 unique client discriminants, folder.move included", () => {
	assert.equal(discriminants.length, 77, "expected 77 discriminants, got " + discriminants.length + ": " + discriminants.join(", "));
	assert.ok(discriminants.includes("chat.order"), "chat.order stays in ClientMessage (PLAN CHAT-REORDER)");
	assert.equal(new Set(discriminants).size, discriminants.length, "ClientMessage discriminants must be unique");
	assert.ok(discriminants.includes("folder.move"), "folder.move stays in ClientMessage (compat-accepted)");
	assert.ok(discriminants.includes("schedule.add"), "schedule.add carries ScheduleTiming");
	assert.ok(discriminants.includes("mcp.test"), "mcp.test stays in ClientMessage (PLAN MK2)");
	assert.ok(discriminants.includes("settings.github-pair") && discriminants.includes("settings.github-unpair") && discriminants.includes("github.test"), "GP3 pairing types stay in ClientMessage");
	assert.ok(discriminants.includes("search.set") && discriminants.includes("search.key") && discriminants.includes("search.key-remove"), "SEARCH-SETTINGS search types stay in ClientMessage");
	assert.ok(block.endsWith(";"), "ClientMessage block ends with its terminating semicolon");
});

test("protocol: no client build variant, but build.status is present", () => {
	// Exact-quote regex: "build" must not match inside "build.status".
	assert.ok(!discriminants.includes("build"), "the server-reply build variant must not be a ClientMessage");
	assert.ok(!/type:\s*"build"/.test(block), "no exact build variant in the ClientMessage block");
	assert.ok(discriminants.includes("build.status"), "build.status (sent by public/) stays a ClientMessage");
	assert.match(block, /type:\s*"build.status"/);
});

// BCUI-1 flip: BillionContextViewConfig joined the export list (the view/reply config shape);
// the zero-import rule and the exact-list strength are unchanged.
// LS-2 flip: LiveBlock/LivePartial/LiveDelta joined (the live-stream projection shapes);
// the zero-import rule and the exact-list strength are unchanged.
test("protocol: shared/protocol.ts is zero-import and exports only ClientMessage + ScheduleTiming + RequestMeta (F1 + PR3-2) + BillionContextViewConfig (BCUI-1) + Voice* (V0-2) + Live* (LS-2)", () => {
	assert.ok(!/^\s*import\s/m.test(protocol), "shared/protocol.ts must import nothing");
	assert.ok(!protocol.includes("../src/"), "shared/protocol.ts must not import from src/");
	// V0-2 flip: VoiceTimingMarks is an `export interface`, so also capture interface exports (same exact-list strength).
	const exportedTypes = [...protocol.matchAll(/^export (?:type|interface)\s+(\w+)/gm)].map((m) => m[1]).sort();
	assert.deepEqual(exportedTypes, ["BillionContextViewConfig", "ClientMessage", "LiveBlock", "LiveDelta", "LivePartial", "RequestMeta", "ScheduleTiming", "ServerMessage", "ViewMessage", "VoiceChatId", "VoiceClientMessage", "VoiceServerMessage", "VoiceTimingMarks"]);
});

test("protocol: ScheduleTiming is defined in shared/protocol.ts with the original shape", () => {
	assert.match(protocol, /export type ScheduleTiming\s*=/);
	for (const kind of ["every", "daily", "weekly"]) {
		assert.ok(protocol.includes("kind: \"" + kind + "\""), "ScheduleTiming must keep the " + kind + " kind");
	}
	assert.match(protocol, /everySeconds:\s*number/);
	assert.match(protocol, /weekdays:\s*number\[\]/);
});

test("protocol: src/chats/schedule.ts imports and re-exports ScheduleTiming from shared/protocol", () => {
	// PR6 flip (same-strength): schedule.ts moved src/ -> src/chats/, relative spec gains one ../.
	assert.match(schedule, /import\s+type\s*\{\s*ScheduleTiming\s*\}\s*from\s*"\.\.\/\.\.\/shared\/protocol\.js"/);
	assert.match(schedule, /export\s+type\s*\{\s*ScheduleTiming\s*\}/);
	assert.ok(!/export type ScheduleTiming\s*=/.test(schedule), "src/chats/schedule.ts must not define ScheduleTiming locally");
});

test("protocol: src/server.ts imports ClientMessage type-only and defines no local union", () => {
	assert.match(server, /import\s+type\s*\{\s*ClientMessage\s*\}\s*from\s*"\.\.\/shared\/protocol\.js"\s*;/);
	assert.ok(!/(^|\n)\s*(export\s+)?type\s+ClientMessage\s*=/.test(server), "src/server.ts must not define type ClientMessage locally");
	assert.ok(!/\bScheduleTiming\b/.test(server), "src/server.ts no longer needs the ScheduleTiming import");
});

test("protocol: routed build.status reply is unchanged (no client build handler)", () => {
	// PR2-5 flip (deliberate, same strength): build.status moved behind the router table;
	// the {type:"build"} reply literal now lives in src/ws/handlers-system.ts. Invariant
	// unchanged: the route key exists in the table and no client "build" handler was added.
	assert.match(router, /"build.status": handleBuildStatus,/);
	const handlersSystem = readFileSync(join(root, "src", "ws", "handlers-system.ts"), "utf8");
	assert.match(handlersSystem, /\{ type: "build", id: socket\.buildId \}/);
	assert.ok(!/msg\.type === "build"/.test(server), "no client handler for the server-reply build message was added");
});

// Arch F3 inventory pins: the wire unions in shared/protocol.ts must match the code that
// handles them (src/server.ts handleMessage), produces them (src/server.ts sends), and
// consumes them (public/app.js handleMessage). Regex-over-source pins only, same style as
// the F1/F2 tests above: no server boot, no ports, no timers.

const appBrowser = readFileSync(join(root, "public", "app.js"), "utf8");

// Slice one `export type ...` block out of shared/protocol.ts (up to the next top-level export).
const protocolBlock = (anchor: string): string => {
	const blockStart = protocol.indexOf(anchor);
	assert.ok(blockStart >= 0, "shared/protocol.ts must contain " + anchor);
	const next = protocol.indexOf("\n\nexport ", blockStart + 1);
	return (next >= 0 ? protocol.slice(blockStart, next) : protocol.slice(blockStart)).trimEnd();
};
const typeDiscriminants = (text: string): string[] => [...text.matchAll(/type:\s*"([^"]+)"/g)].map((m) => m[1]);
const sortedUnique = (values: string[]): string[] => [...new Set(values)].sort();

// (a) Handled side: the quoted route keys in src/ws/router.ts ONLY. PR2-6 final flip
// (deliberate, same strength): the legacy chain inside handleMessage is deleted and the
// whole dispatch lives in dispatchWsMessage (src/ws/router.ts), so the handled set is
// exactly the route keys, still exactly the 64 discriminants and still duplicate-free.
// The old server-slice derivation is replaced by an assertion that no msg.type comparison
// remains inside handleMessage, so a legacy branch cannot creep back uncounted. The
// handler is `const handleMessage = async (raw) => ...`; slice to the socket registration
// right after it so no comparison outside the dispatch leaks in.
const handleStart = server.indexOf("const handleMessage = async");
assert.ok(handleStart >= 0, "src/server.ts must define handleMessage as a const async arrow");
const handleEnd = server.indexOf('socket.on("message"', handleStart);
assert.ok(handleEnd > handleStart, "src/server.ts socket message registration must follow handleMessage");
const handleBlock = server.slice(handleStart, handleEnd);
assert.ok(!/msg\.type ===/.test(handleBlock), "no legacy msg.type comparisons remain in handleMessage; dispatch lives in src/ws/router.ts");
const router = readFileSync(join(root, "src", "ws", "router.ts"), "utf8");
const routeKeys = [...router.matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1]);
const allHandledDiscriminants = [...routeKeys];
// PR3-3 flip (deliberate, same strength or stronger): canonical discriminants are the
// route keys; the one-release inbound aliases are a disjoint 64-entry old->canonical
// table whose values are exactly the canonical set (exactly-one: every old name lands
// on exactly one route, no canonical name is also an alias key).
const aliasLine = router.split("\n").find((l) => l.startsWith("export const legacyAliases")) || "";
assert.ok(aliasLine.length > 0, "src/ws/router.ts must export legacyAliases on one line");
const aliasKeys = [...aliasLine.matchAll(/"([^"]+)":/g)].map((m) => m[1]);
const aliasValues = [...aliasLine.matchAll(/:\s*"([^"]+)"/g)].map((m) => m[1]);

test("protocol F3a: ClientMessage discriminants exactly match the router route keys (canonical; legacy aliases disjoint)", () => {
	assert.equal(discriminants.length, 77, "expected 77 ClientMessage discriminants, got " + discriminants.length);
	assert.equal(routeKeys.length, new Set(routeKeys).size, "duplicate route key in src/ws/router.ts: " + routeKeys.join(", "));
	assert.equal(sortedUnique(allHandledDiscriminants).length, 77, "handled msg.type values: " + [...new Set(allHandledDiscriminants)].join(", "));
	assert.ok(discriminants.includes("enforcement.unlock"), "enforcement.unlock stays in ClientMessage (TOOL-LOSS Card 3)");
	assert.deepEqual(sortedUnique(allHandledDiscriminants), sortedUnique(discriminants));
	assert.equal(aliasKeys.length, new Set(aliasKeys).size, "duplicate legacy alias key in src/ws/router.ts: " + aliasKeys.join(", "));
	assert.equal(aliasKeys.length, 68, "expected 68 legacy aliases, got " + aliasKeys.length + ": " + aliasKeys.join(", "));
	assert.deepEqual(sortedUnique(aliasValues), sortedUnique(routeKeys.filter((k) => !["search.set", "search.key", "search.key-remove", "providers.set", "providers.remove", "providers.test", "chat.order", "enforcement.unlock", "chat.rename"].includes(k))), "every legacy alias must target a canonical route key (SEARCH-SETTINGS, PROV1, CHAT-REORDER and TOOL-LOSS routes born canonical: no legacy alias)");
	assert.deepEqual(aliasKeys.filter((k) => routeKeys.includes(k)), [], "legacy alias keys must be disjoint from canonical route keys (exactly-one)");
});

test("protocol PR3-2: every ClientMessage variant carries optional requestId; stamped reply variants declare it", () => {
	const clientBlock = protocolBlock("export type ClientMessage");
	assert.equal((clientBlock.match(/& RequestMeta/g) || []).length, 77, "all 77 ClientMessage variants intersect RequestMeta");
	assert.ok(protocol.includes("export type RequestMeta = { requestId?: string };"), "RequestMeta is the { requestId?: string } shape");
	// Reviewer MED-2 flip (same strength): the router now stamps ALL direct replies
	// when a valid requestId is present (no stampedReplyTypes gate); the result
	// variant still declares requestId and fan-out-only error declares none.
	assert.ok(router.includes("stampReply"), "router stampReply helper stamps direct replies");
	assert.ok(!router.includes("stampedReplyTypes"), "no stamped-types gate remains (MED-2 stamp-all)");
	const stampedLine = protocol.split("\n").find((l) => l.includes(`{ type: "result";`));
	assert.ok(stampedLine && stampedLine.includes("requestId?: string"), "ServerMessage result declares optional requestId");
	const errorLine = protocol.split("\n").find((l) => l.includes(`{ type: "error";`));
	assert.ok(errorLine && !errorLine.includes("requestId"), "ServerMessage error (fan-out only) declares no requestId");
});
test("protocol PR3-3: ClientMessage discriminants are canonical area.verb names", () => {
	for (const d of discriminants) assert.match(d, /^[a-z][a-z-]*\.[a-z][a-z-]*$/, "discriminant " + d + " must be kebab area.verb");
	assert.ok(discriminants.includes("folder.move"), "sender-less folder.move compat type renamed to folder.move");
	assert.ok(!discriminants.includes("billioncontext") && discriminants.includes("settings.billion-context"), "no-separator names are split");
});

// ServerMessage discriminants: the union block PLUS "view" — ViewMessage is a member of the
// ServerMessage union by reference, so its `type: "view"` discriminant is pinned explicitly.
assert.deepEqual(typeDiscriminants(protocolBlock("export type ViewMessage")), ["view"], "ViewMessage discriminant must be exactly view");
// V0-2 flip (deliberate, same strength): voice-text/voice-audio moved from ServerMessage
// to VoiceServerMessage (/ws/voice); derived here by filtering that block's discriminants
// (not hardcoded) so the F3b bijection stays exact (their producers in
// src/ws/voice-socket.ts are already covered by the src/ws/*.ts scan below).
// T1 flip (deliberate, same strength): transcript.partial/transcript.final/turn.closed
// are now emitted by the server turn close path on /ws/voice (src/ws/voice-socket.ts),
// so the same filtered pin extends to them; counts rise 36 -> 39 in F3b/PR3-4 below.
// B2 flip (deliberate, same strength): +interrupt.confirm/+interrupt.cancel (server barge-in
// decisions on /ws/voice, producers in voice-socket.ts, consumer in public/voice/socket.js
// via B1 onInterrupt); counts rise 39 -> 41 in F3b/PR3-4 below.
const voiceServerDiscriminants = typeDiscriminants(protocolBlock("export type VoiceServerMessage"));
const serverMessageDiscriminants = [
	...typeDiscriminants(protocolBlock("export type ServerMessage")),
	"view",
	...voiceServerDiscriminants.filter((d) => d === "voice-text" || d === "voice-audio" || d === "transcript.partial" || d === "transcript.final" || d === "turn.closed" || d === "interrupt.confirm" || d === "interrupt.cancel"),
];

// Producer side: every `type: "..."` literal in src/server.ts PLUS src/ws/handlers-chat.ts,
// minus the harness submission payloads `conv.submit({ type: "input" | "continue" }, ...)` —
// those are pi harness payloads, never socket wire messages, so they are not ServerMessage
// discriminants. PR2-2 flip (deliberate, same strength): the moved chat replies (error sends)
// now live in the handlers, so the producer source is server.ts + handlers-chat.ts concatenated;
// the exact-bijection assertion (32 unique, deep-equal sets after the PR3-4 flip) is unchanged.
// PR2-3 flip (same strength): producer source extended to handlers-schedules.ts + handlers-settings.ts.
// PR2-4 flip (same strength): producer source extended to handlers-folders.ts.
// PR2-6 flip (same strength): the producer source is now src/server.ts plus EVERY
// src/ws/*.ts file (handlers-*, router.ts, session.ts), read from the directory so a
// new handler module can never be silently left out of the bijection.
// PR3-4 flip (same strength): answer/push/delegate-cancel/api-key-error variants deleted,
// unified result added (35 -> 32 discriminants); producer literals converted mechanically.
const wsSources = readdirSync(join(root, "src", "ws")).filter((f) => f.endsWith(".ts")).sort().map((f) => readFileSync(join(root, "src", "ws", f), "utf8"));
// T1 flip (deliberate, same strength): server.ts constructs { type: "chat.submit", ... }
// internally to reuse the real handleSubmit for voice-turn submission (submitSpoken);
// that literal is a ClientMessage discriminant (pinned exactly by F3a route keys), not a
// ServerMessage producer, so it is excluded here like the input/continue payloads above.
const producerDiscriminants = typeDiscriminants(server + "\n" + wsSources.join("\n")).filter((d) => d !== "input" && d !== "continue" && d !== "chat.submit");

// Arch E2 flip: +view-patch raises both F3b counts 32 -> 33 (producer in server.ts buildText, consumer HANDLERS arm in app.js).
// PLAN LE1 flip (deliberate, same strength): +view-earlier raises both F3b counts 33 -> 34 (producer in handlers-chat.ts handleEarlier, consumer HANDLERS arm in app.js).
// PLAN MK2 flip (deliberate, same strength): +mcp-test raises both F3b counts 34 -> 35 (producer in handlers-secrets.ts handleMcpTest; deliberately NO consumer HANDLERS arm - F3c exception, rendered from the Test button's wsRequester .then()).
// PLAN GP3 flip (deliberate, same strength): +github-test raises both F3b counts 35 -> 36 (producer in handlers-secrets.ts handleGithubTest; deliberately NO consumer HANDLERS arm - F3c exception, rendered from the Git repos Test button's wsRequester .then()).
// PLAN T1 flip (deliberate, same strength): +transcript.partial/+transcript.final/+turn.closed raises both F3b counts 36 -> 39 (producers in src/ws/voice-socket.ts close path; deliberately NO consumer HANDLERS arm yet - F3c exception, emitted on /ws/voice but not yet consumed (socket.js handles only result so far; L1 adds the consumer)).
// B2 flip (deliberate, same strength): +interrupt.confirm/+interrupt.cancel raises both counts 39 -> 41 (producers in src/ws/voice-socket.ts sendDecision; consumer public/voice/socket.js onInterrupt from B1).
// PROV1 flip (deliberate, same strength): +providers-test raises both counts 41 -> 42 (producer in handlers-system.ts handleProvidersTest; deliberately NO consumer HANDLERS arm - F3c exception, rendered from the Custom provider Test button wsRequester .then()).
test("protocol F3b: every ServerMessage discriminant has a producer in src/server.ts + src/ws/*.ts (exact bijection)", () => {
	assert.equal(sortedUnique(serverMessageDiscriminants).length, 42, "expected 42 ServerMessage discriminants, got " + [...new Set(serverMessageDiscriminants)].join(", "));
	assert.equal(sortedUnique(producerDiscriminants).length, 42, "producer literals in src/server.ts + src/ws/*.ts: " + [...new Set(producerDiscriminants)].join(", "));
	assert.deepEqual(sortedUnique(producerDiscriminants), sortedUnique(serverMessageDiscriminants));
});

// (c) Consumer side: public/app.js wires ws.onmessage to handleMessage(e) (public/app.js:91), an
// if/else chain on `msg.type === "..."` (public/app.js:1827-2128). Slice that function (to the
// next top-level const) and collect its msg.type comparisons. "error" appears in several guarded
// branches plus the final plain branch and counts once; it is a ServerMessage discriminant with
// a consumer. (Other .type === "..." comparisons in app.js are content-block checks, not msg.type.)
const consumerStart = appBrowser.indexOf("function handleMessage(e)");
assert.ok(consumerStart >= 0, "public/app.js must define handleMessage(e)");
// PR7-3 flip: const input moved app.js -> state.js; slice now ends at the next top-level declaration (growInput).
const consumerEnd = appBrowser.indexOf("\nfunction growInput()", consumerStart);
assert.ok(consumerEnd > consumerStart, "public/app.js handleMessage must end before the input wiring");
const consumerBlock = appBrowser.slice(consumerStart, consumerEnd);
// PR7-5 flip (same-strength): dispatch is a HANDLERS table + cascade now, not an if/else chain.
// Consumers = HANDLERS keys (per-type handlers) plus the msg.type literals in handleMessage's
// result/error cascade + generic arm (result/error consume via the cascade, not the table).
const tableStart = appBrowser.indexOf("const HANDLERS = {");
const tableEnd = appBrowser.indexOf("\n};", tableStart);
assert.ok(tableStart >= 0 && tableEnd > tableStart, "public/app.js must define the HANDLERS dispatch table");
assert.match(consumerBlock, /Object\.hasOwn\(HANDLERS, msg\.type\)/, "dispatch lookup is own-property (PR7 review LOW: prototype type names must not route)");
const tableBlock = appBrowser.slice(tableStart, tableEnd);
const consumerDiscriminants = [
	...[...tableBlock.matchAll(/^\t"([^"]+)": on[A-Z]/gm)].map((m) => m[1]),
	...[...consumerBlock.matchAll(/msg\.type === "([^"]+)"/g)].map((m) => m[1]),
];

// Documented view/open-driven consumer exceptions: ServerMessage discriminants with NO msg.type
// branch in public/app.js handleMessage, pinned absent below so that adding a branch for one
// fails here and forces updating this list.
// - delegates: state rides the view payload — the view branch calls showDelegates(msg.delegates)
//   (public/app.js:1845; "server sends delegates with each view", public/app.js:3366). The
//   standalone ack the server sends after applyChat has no branch.
// - delegate-cancel-result was the third exception until PR3-4 deleted the variant: its
//   ack now arrives as kind:"delegate-cancel" on the result branch, still with no
//   dedicated consumer logic (the ack only settles the requestId registry).
// - push-allow: broadcast ack with no branch. The "pushes without asking" checkbox state is
//   driven by the workspace message's config (cfg.pushWithoutAsking in showWorkspace,
//   public/app.js:3652), not by this broadcast.
// - mcp-test: the Settings Test button renders the reply from its wsRequester .then() (PLAN MK2),
//   deliberately with no HANDLERS entry (a table branch plus the .then() would double-render).
// - github-test: the Git repos Test button renders the reply from its wsRequester .then() (PLAN GP3),
//   deliberately with no HANDLERS entry (same double-render reason as mcp-test).
// - providers-test: the Custom provider Test button renders the reply from its wsRequester .then() (PLAN PROV1),
//   deliberately with no HANDLERS entry (same double-render reason as mcp-test).
// V0-2 flip (deliberate, same strength): voice-text/voice-audio are consumed by
// public/voice/socket.js callbacks (wired in app.js), deliberately with no HANDLERS arm.
// T1 flip (deliberate, same strength): transcript.partial/transcript.final/turn.closed are
// emitted on /ws/voice by the server turn close path; app.js has no HANDLERS arm for them
// yet (client consumption lands with the listening cards), so they join the exceptions.
// B2 flip (deliberate, same strength): interrupt.confirm/interrupt.cancel are consumed by
// public/voice/socket.js handleMessageData -> onInterrupt -> barge-in.js (B1), deliberately
// with no app.js HANDLERS arm (they ride the separate voice socket, like voice-text above).
const consumerExceptions = ["delegates", "push-allow", "mcp-test", "github-test", "voice-text", "voice-audio", "transcript.partial", "transcript.final", "turn.closed", "interrupt.confirm", "interrupt.cancel", "providers-test"];

test("protocol F3c: every ServerMessage discriminant except the documented view/open exceptions has an app.js consumer branch", () => {
	const expected = sortedUnique(serverMessageDiscriminants).filter((d) => !consumerExceptions.includes(d));
	const consumers = sortedUnique(consumerDiscriminants);
	assert.equal(consumers.length, 30, "app.js consumer discriminants: " + consumers.join(", "));
	assert.deepEqual(consumers.filter((d) => !expected.includes(d)), [], "app.js msg.type branches with no ServerMessage discriminant");
	assert.deepEqual(expected.filter((d) => !consumers.includes(d)), [], "ServerMessage discriminants with no app.js consumer branch");
	for (const exception of consumerExceptions) {
		assert.ok(!consumers.includes(exception), exception + " must stay branch-less in app.js (documented exception) - update the F3 exception list if a branch is added");
	}
});

// PLAN LE1 flip (deliberate, same strength): +earlier alias for chat.earlier; 65 -> 66 old names.
// PLAN MK2 flip (deliberate, same strength): +mcp-test alias for mcp.test; 66 -> 67 old names.
// PLAN GP3 flip (deliberate, same strength): +github-pair/+github-unpair/+github-test aliases; 67 -> 70 old names.
// V0-2 flip (deliberate, same strength): -voice-stt/-voice-tts aliases removed with the voice socket move; 70 -> 68 old names.
test("protocol PR3-6: legacy alias sunset pin — 68 old names, disjoint from canonical, bijecting onto the route keys", () => {
	const aliasLine = router.split("\n").find((l) => l.includes("export const legacyAliases"));
	assert.ok(aliasLine, "src/ws/router.ts exports legacyAliases (one-release inbound aliases; removal is a deliberate later card — see PLAN PR3-6)");
	const pairs = [...aliasLine.matchAll(/"([^"]+)":\s*"([^"]+)"/g)].map((m) => [m[1], m[2]] as const);
	assert.equal(pairs.length, 68, "legacyAliases must stay complete (68 old names) until the recorded sunset");
	const olds = pairs.map((p) => p[0]);
	const news = pairs.map((p) => p[1]);
	assert.equal(new Set(olds).size, 68, "duplicate legacy alias name in " + olds.join(", "));
	const canonical = new Set(routeKeys);
	for (const old of olds) assert.ok(!canonical.has(old), "legacy alias " + old + " collides with a canonical route name");
	for (const name of news) assert.ok(canonical.has(name), "legacy alias target " + name + " is not a canonical route");
	assert.deepEqual(sortedUnique(news), sortedUnique(routeKeys.filter((k) => !["search.set", "search.key", "search.key-remove", "providers.set", "providers.remove", "providers.test", "chat.order", "enforcement.unlock", "chat.rename"].includes(k))), "aliases biject onto the 68 legacy-targeted canonical routes (SEARCH-SETTINGS and PROV1 three each born canonical; CHAT-REORDER chat.order and TOOL-LOSS enforcement.unlock born canonical)");
});

test("protocol PR3-4: unified result variant carries ok and the preserved context fields", () => {
	const line = protocol.split("\n").find((l) => l.includes(`{ type: "result";`));
	assert.ok(line, "ServerMessage declares a result variant");
	for (const field of ["ok: boolean", "error?: string", "kind?:", "taskId?: number", "key?: string", "conversationId?: number", "reauth?: true", "restoreText?: string", "requestId?: string"]) {
		assert.ok(line.includes(field), "result variant declares " + field);
	}
	for (const gone of ["answer-result", "push-result", "delegate-cancel-result", "api-key-error"]) {
		assert.ok(!protocol.includes(`{ type: "${gone}";`), gone + " variant deleted");
	}
	const errorLine = protocol.split("\n").find((l) => l.includes(`{ type: "error";`));
	assert.equal(errorLine?.trim(), `| { type: "error"; message: string }`, "fan-out error variant is the minimal {type,message} shape");
});

// Arch E2 flip: +view-patch (33 = 35 - 4 deleted + result + view-patch).
// PLAN LE1 flip: +view-earlier (34 = 33 + view-earlier).
// PLAN MK2 flip: +mcp-test (35 = 34 + mcp-test).
// PLAN GP3 flip: +github-test (36 = 35 + github-test).
// PLAN T1 flip: +transcript.partial/+transcript.final/+turn.closed (39 = 36 + those three, pinned from VoiceServerMessage).
// PLAN B2 flip: +interrupt.confirm/+interrupt.cancel (41 = 39 + those two, pinned from VoiceServerMessage).
// PLAN PROV1 flip: +providers-test (42 = 41 + providers-test).
test("protocol PR3-4: ServerMessage is 42 discriminants with result in and the deleted four out", () => {
	assert.equal(serverMessageDiscriminants.length, 35 - 4 + 1 + 1 + 1 + 1 + 1 - 2 + 2 + 3 + 2 + 1, "42 = 35 - 4 deleted + result + view-patch + view-earlier + mcp-test + github-test - voice-text/voice-audio (moved to VoiceServerMessage, pinned in F3b) + their pin + transcript.partial/transcript.final/turn.closed (T1) + interrupt.confirm/interrupt.cancel (B2) + providers-test (PROV1)");
	assert.ok(serverMessageDiscriminants.includes("result") && serverMessageDiscriminants.includes("error"), "result and fan-out error both present");
	for (const gone of ["answer-result", "push-result", "delegate-cancel-result", "api-key-error"]) assert.ok(!serverMessageDiscriminants.includes(gone), gone + " absent");
});
