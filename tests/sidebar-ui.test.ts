// Sidebar markup + CSS + wiring (GUI Phase 5 Card 5B): brand row, chat search, folder
// picker as a select, Settings in the sidebar footer, 272px default width and amber
// waiting dots. Part 1 pins public/index.html + public/app.css; the last test pins the
// part 2 app.js wiring (picker options, sections, search, Ctrl+K, brand-dot mirror).
import { test } from "node:test";
import assert from "node:assert/strict";
import { last760Inner, readPublic } from "./helpers/ui-source.ts";

const html = readPublic("index.html");
const css = readPublic("app.css");
const appJs = readPublic("app.js");
const stateJs = readPublic("state.js");

const segment = (open: string, close: string, from = 0) => {
	const start = html.indexOf(open, from);
	assert.ok(start >= 0, `${open} is in the page`);
	const end = html.indexOf(close, start);
	assert.ok(end > start, `${open} is closed by ${close}`);
	return html.slice(start, end);
};

const chatsAside = segment('<aside id="chats">', "</aside>");
const topHeader = segment('<div id="top">', '<dialog id="globaldlg"');

test("the sidebar carries the brand row, a search box and the folder picker as a select, not a text input", () => {
	assert.ok(chatsAside.includes('id="brandrow"'), "#brandrow is at the top of the chats column");
	assert.ok(chatsAside.includes('id="branddot"'), "#branddot is in the chats column");
	assert.match(chatsAside, /id="branddot"[^>]*data-state="off"/, "#branddot starts off until setStatus mirrors into it (part 2)");
	assert.ok(chatsAside.includes('id="brandname"'), "#brandname is in the chats column");
	assert.match(chatsAside, /id="brandname">Pi Durable</, "#brandname reads Pi Durable");

	const search = chatsAside.match(/<input[^>]*\bid="chatsearch"[^>]*>/)?.[0] ?? "";
	assert.ok(search, "#chatsearch is an input in the chats column");
	assert.ok(search.includes('type="search"'), "#chatsearch is type=search");
	assert.ok(search.includes('placeholder="Search chats"'), "#chatsearch prompts to search chats");

	assert.match(chatsAside, /<select[^>]*\bid="newfolder"/, "#newfolder is a select in the chats column");
	assert.doesNotMatch(html, /<input[^>]*\bid="newfolder"/, "no text input with id=newfolder remains");

	for (const id of ["new", "newmsg", "notifybar", "chatlist"]) assert.ok(chatsAside.includes(`id="${id}"`), `#${id} is still in the chats column`);

	const order = ['id="branddot"', 'id="chatsearch"', 'id="newfolder"', 'id="new"', 'id="chatlist"', 'id="sidefoot"'].map((s) => chatsAside.indexOf(s));
	assert.ok(order.every((n) => n >= 0), "brand, search, picker, list and footer all exist in the sidebar");
	assert.deepEqual([...order].sort((a, b) => a - b), order, "brand row first, then search/picker, list, and the footer last");
});

test("Settings sits exactly once, in the sidebar footer and no longer in the header", () => {
	assert.equal([...html.matchAll(/id="globalbtn"/g)].length, 1, "id=globalbtn occurs exactly once in the page");
	assert.ok(chatsAside.includes('id="globalbtn"'), "#globalbtn is inside the chats aside");
	assert.ok(chatsAside.includes('id="sidefoot"'), "#sidefoot wraps the moved Settings button");
	assert.ok(chatsAside.includes('id="sideversion"'), "#sideversion sits in the sidebar footer next to Settings");
	assert.ok(chatsAside.indexOf('id="sidefoot"') < chatsAside.indexOf('id="globalbtn"'), "#globalbtn is inside #sidefoot");
	const foot = chatsAside.slice(chatsAside.indexOf('id="sidefoot"'));
	assert.ok(foot.slice(0, foot.indexOf("</div>")).includes('id="globalbtn"'), "#globalbtn is contained in the #sidefoot div, not merely after it in the aside");
	assert.ok(!topHeader.includes('id="globalbtn"'), "#globalbtn is not in the #top header any more");
});

test("the chats splitter announces the 272px default width", () => {
	assert.match(html, /id="chatsplit"[^>]*aria-valuenow="272"/, "#chatsplit aria-valuenow is 272");
	assert.doesNotMatch(html, /id="chatsplit"[^>]*aria-valuenow="256"/, "the old 256 default is gone from the splitter");
});

test("the sidebar CSS is 272px wide with the chat list as its scrolling child and a footer at the bottom", () => {
	assert.match(css, /#chats \{[^}]*width: 272px/, "#chats is 272px wide");
	assert.doesNotMatch(css, /#chats \{[^}]*overflow-y:\s*auto/, "#chats itself does not scroll — only #chatlist does (D6)");
	assert.match(css, /#chats \{[^}]*display: flex; flex-direction: column/, "#chats is a flex column");
	assert.match(css, /#chatlist \{[^}]*flex: 1;/, "#chatlist grows to fill the column");
	assert.match(css, /#chatlist \{[^}]*min-height: 0;/, "#chatlist can shrink inside the column");
	assert.match(css, /#chatlist \{[^}]*overflow-y:\s*auto;/, "#chatlist scrolls itself");
	assert.match(css, /#brandrow \{[^}]*display: flex;[^}]*align-items: center;/, "#brandrow is a flex row");
	assert.match(css, /#brandname \{[^}]*font-weight: 600;/, "#brandname is semibold");
	assert.match(css, /#sidefoot \{[^}]*border-top: 1px solid var\(--line\);/, "#sidefoot is ruled off from the list");
	assert.match(css, /#sideversion \{[^}]*color: var\(--faint\);/, "#sideversion is faint small text");
	assert.match(css, /\.section-head \{ color: var\(--faint\); padding: \.4rem \.5rem \.3rem; margin-top: \.3rem; \}/, "PR8-1: .section-head keeps faint colour + padding/margin; size/weight/tracking/uppercase now come from .overline");
});

test("the brand dot mirrors the header status dot colours per data-state", () => {
	assert.match(css, /#branddot \{/, "a #branddot rule exists");
	assert.match(css, /#branddot\[data-state="off"\] \{ background: var\(--faint\); \}/, "off is the same faint as #status");
	// Card 4A deliberate flip: both dots now use var(--status-ok) (was literal #4fb477 in both rules);
	// the mirroring contract is now "same token", with the token value pinned in :root.
	assert.match(css, /#branddot\[data-state="ok"\] \{ background: var\(--status-ok\); \}/, "ok is the same green as #status");
	assert.match(css, /#branddot\[data-state="error"\] \{ background: var\(--error-fg\); \}/, "error is the same red as #status");
	assert.match(css, /#status\[data-state="ok"\]::before \{ background: var\(--status-ok\); \}/, "#status ok green is the token being mirrored");
	assert.match(css, /--status-ok: #4fb477;/, "the mirrored green unchanged in :root");
});

test("waiting dots are amber, not accent blue, and still pulse", () => {
	assert.match(css, /\.chat-attention-dot \{[^}]*background: var\(--attn\)/, "chat attention dot is amber");
	assert.match(css, /\.chat-attention-dot \{[^}]*animation: pdw-pulse/, "chat attention dot still blinks");
	assert.match(css, /\.folder-attention-dot \{[^}]*background: var\(--attn\)/, "folder attention dot is amber");
	assert.match(css, /\.folder-attention-dot \{[^}]*animation: pdw-pulse/, "folder attention dot still blinks");
	assert.doesNotMatch(css, /\.chat-attention-dot \{[^}]*background: var\(--accent\)/, "chat attention dot is no longer accent blue");
	assert.doesNotMatch(css, /\.folder-attention-dot \{[^}]*background: var\(--accent\)/, "folder attention dot is no longer accent blue");
});

test("app.js wires the sidebar: picker options, sections, search, Ctrl+K, brand dot and footer version (part 2)", () => {
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	assert.match(appJs, /from "\.\/views\/sidebar-view\.js"/, "app.js imports the sidebar-view helpers");
	for (const name of ["sidebarSections", "filterSidebarGroups", "folderOptions", "firstMatchId", "NEW_FOLDER_OPTION"]) assert.ok(appJs.includes(name), `app.js uses ${name}`);
	assert.ok(appJs.includes('sectionHead.className = "section-head overline"'), "renderChats emits section heads with overline (PR8-1)");
	assert.ok(appJs.includes('"No chats match"'), "renderChats shows the no-match line while searching");
	assert.ok(appJs.includes("pickerOptions.some"), "picker rebuild preserves a still-valid selection");
	assert.ok(appJs.includes("brandDot.dataset.state"), "setStatus mirrors the dot state onto the brand dot");
	assert.ok(appJs.includes("brandDot.title = label"), "setStatus mirrors the status label onto the brand dot title");
	assert.ok(appJs.includes("sideVersion.textContent = verText"), "showSettings fills the sidebar footer version with the About string");
	assert.ok(appJs.includes('chatSearch.addEventListener("input"'), "typing in the search box re-renders the list");
	assert.ok(appJs.includes("firstMatchId(filterSidebarGroups"), "Enter in the search box opens the first match");
	assert.match(appJs, /e\.key\.toLowerCase\(\) === "k"/, "Ctrl+K focuses the search box");
	assert.ok(appJs.includes("chatSearch.focus()") && appJs.includes("chatSearch.select()"), "Ctrl+K focuses and selects the search box");
	// PR1-3 flip: the + New folder sentinel asks via the styled dialog, not a native prompt.
	assert.ok(appJs.includes('await confirmAction({ title: "New folder?", body: "Create a folder and start the new chat in it.", confirmLabel: "Create folder", inputLabel: "Folder name for the new chat" })'), "the + New folder… sentinel asks for a name via the styled dialog");
	assert.doesNotMatch(appJs, /\bprompt\(/, "no native prompt remains in app.js");
});

// Card 5C: the 56px collapsible rail — #railbtn in the brand row, #railnew (expand-only) before the
// list, body.chats-rail CSS, and the applyRail wiring in app.js (persistence without overwriting the
// saved expanded chatsWidth, flat initials buttons, splitter guards, Ctrl+K expands first).
test("the rail toggle sits in the brand row and #railnew stands before the chat list, exactly once each", () => {
	const brandrow = segment('<div id="brandrow">', "</div>");
	assert.match(brandrow, /id="railbtn"[^>]*aria-pressed="false"/, "#railbtn is in the brand row, starting unpressed");
	assert.ok(brandrow.indexOf('id="railbtn"') > brandrow.indexOf('id="brandname"'), "#railbtn follows #brandname in the brand row");
	assert.equal([...html.matchAll(/id="railbtn"/g)].length, 1, "id=railbtn occurs exactly once in the page");
	assert.equal([...html.matchAll(/id="railnew"/g)].length, 1, "id=railnew occurs exactly once in the page");
	assert.match(chatsAside, /<button[^>]*\bid="railnew"[^>]*title="Expand the chats bar"/, "#railnew is an expand-only button");
	const railnewAt = chatsAside.indexOf('id="railnew"');
	assert.ok(railnewAt > 0 && railnewAt < chatsAside.indexOf('id="chatlist"'), "#railnew sits immediately before #chatlist in the chats column");
});

test("rail CSS collapses #chats to 56px, hides the wide-bar controls and splitter, and styles the rail chats", () => {
	assert.match(css, /body\.chats-rail #chats \{[^}]*width: 56px;/, "body.chats-rail #chats is 56px wide");
	assert.match(css, /body\.chats-rail #chatsplit \{ display: none; \}/, "the splitter is hidden in rail");
	for (const sel of ["#brandname", "#chatsearch", "#newfolder", "#new", "#newmsg", "#notifybar", "#sideversion"]) assert.ok(css.includes(`body.chats-rail ${sel}`), `${sel} is hidden in rail`);
	assert.match(css, /body\.chats-rail #brandrow \{[^}]*justify-content: center;/, "the brand row centres in rail");
	assert.match(css, /body\.chats-rail #sidefoot \{[^}]*justify-content: center;/, "the sidebar footer centres in rail");
	assert.match(css, /body\.chats-rail #sidefoot #globalbtn span \{ display: none; \}/, "Settings is icon-only in rail (its label span hides, the svg stays)");
	assert.match(css, /#railnew \{ display: none; \}/, "#railnew is hidden outside rail");
	assert.match(css, /body\.chats-rail #railnew \{[^}]*display: flex;/, "#railnew shows in rail");
	assert.match(css, /\.rail-chat \{[^}]*border-radius: var\(--r-round\);[^}]*background: var\(--surface-2\);/, "rail chats are round initials buttons");
	assert.match(css, /\.rail-chat\.active \{[^}]*background: var\(--accent\);/, "the open chat's rail button is accented");
	// Card 4D: .chat-failed-dot joins the rail corner-badge selector list (same absolute positioning).
	assert.match(css, /\.rail-chat \.chat-attention-dot, \.rail-chat \.chat-working-dot, \.rail-chat \.chat-unread-dot, \.rail-chat \.chat-failed-dot \{[^}]*position: absolute;/, "marker badges sit on the rail button corner");
	const mobile = last760Inner(css);
	// Card 7B/D2: the mobile rail full-width override is superseded by the chats drawer rule
	// (its !important width also beats the JS inline 56px width).
	assert.ok(mobile.includes("#chats { display: none; }"), "on mobile the chats drawer is closed by default (no 40vh stack)");
	assert.ok(mobile.includes("body.chats-open #chats { display: flex; position: fixed;"), "on mobile #chats is a fixed drawer when body.chats-open");
	assert.ok(mobile.includes("width: min(320px, 85vw) !important;"), "the drawer width beats the JS inline width");
	assert.ok(mobile.includes("body.chats-rail #railbtn { display: none; }"), "on mobile the rail toggle hides");
});

test("app.js wires the rail: applyRail persistence, initials buttons, splitter guards and Ctrl+K expansion", () => {
	// PR7-2 flip (same-strength): view modules moved to public/views/; app.js spec is ./views/<name>.js.
	const importLine = appJs.split("\n").find((l) => l.includes('from "./views/sidebar-view.js"')) ?? "";
	for (const name of ["parseRail", "chatInitials", "RAIL_KEY", "RAIL_WIDTH"]) assert.ok(importLine.includes(name), `app.js imports ${name} from sidebar-view`);
		// PR7-3 flip (same-strength): declaration moved app.js -> state.js; assert reads state.js text.
	assert.ok(stateJs.includes("const railBtn = document.getElementById(\"railbtn\")"), "state.js grabs #railbtn");
		// PR7-3 flip: declaration moved app.js -> state.js.
	assert.ok(stateJs.includes("const railNew = document.getElementById(\"railnew\")"), "state.js grabs #railnew");
	assert.ok(appJs.includes("function applyRail(on, save)"), "applyRail exists");
	assert.ok(appJs.includes('document.body.classList.toggle("chats-rail", on)'), "applyRail toggles body.chats-rail");
	assert.ok(appJs.includes('railBtn.setAttribute("aria-pressed", String(on))'), "applyRail mirrors aria-pressed");
	assert.ok(appJs.includes('railBtn.setAttribute("aria-label", on ? "Expand chats bar" : "Collapse chats bar")'), "applyRail swaps the toggle aria-label");
	assert.ok(!appJs.includes('railBtn.textContent = on ? "»" : "«"'), "applyRail no longer swaps the toggle glyph text");
	assert.ok(appJs.includes('railBtn.title = on ? "Expand chats bar" : "Collapse chats bar to a rail"'), "applyRail swaps the toggle title");
	assert.ok(appJs.includes('splitEl.setAttribute("aria-valuenow", String(RAIL_WIDTH))'), "railing sets the splitter aria value to the rail width");
	assert.ok(appJs.includes('localStorage.setItem(RAIL_KEY, on ? "1" : "0")'), "the rail choice persists under RAIL_KEY");
	assert.ok(appJs.includes("chatsEl.style.width = RAIL_WIDTH + \"px\""), "railing sets the inline width to RAIL_WIDTH, bypassing the clamp");
	assert.ok(appJs.includes("railBtn.onclick = () => applyRail(!appState.railOn);"), "#railbtn toggles the rail");
	assert.ok(appJs.includes("railNew.onclick = () => applyRail(false);"), "#railnew only expands");
	assert.ok(appJs.includes("parseRail(localStorage.getItem(RAIL_KEY))"), "the saved rail preference is parsed on load");
	assert.ok(appJs.includes("applyRail(appState.savedRail, false)"), "the load-time rail restore does not rewrite the preference");
	assert.ok(appJs.includes("chatInitials("), "rail buttons are labelled with chatInitials");
	assert.ok(appJs.includes('"rail-chat"'), "rail buttons carry the rail-chat class");
	assert.ok((appJs.match(/if \(appState\.railOn\) return;/g) ?? []).length >= 2, "both splitter handlers early-return in rail");
	const applyStart = appJs.indexOf("function applyRail(on, save)");
	assert.ok(applyStart >= 0, "applyRail is defined");
	const applyBody = appJs.slice(applyStart, appJs.indexOf("\n}\n", applyStart));
	assert.ok(applyBody.includes("setChatWidth(parseChatWidth(tryLocalGet(CHAT_WIDTH_KEY)), false)"), "expanding restores the saved expanded width");
	assert.doesNotMatch(applyBody, /localStorage\.setItem\(CHAT_WIDTH_KEY/, "applyRail never writes the saved chatsWidth (it survives a rail round-trip)");
	const kAt = appJs.indexOf('e.key.toLowerCase() === "k"');
	assert.ok(kAt >= 0, "the Ctrl+K branch exists");
	const expandAt = appJs.indexOf("applyRail(false)", kAt);
	const focusAt = appJs.indexOf("chatSearch.focus()", kAt);
	assert.ok(expandAt > kAt && focusAt > expandAt, "Ctrl+K expands the rail (applyRail(false)) before focusing the search box");
});

test("GUI audit sidebar fixes: Escape owns the folder menu, search guards, unfiled dead ends, drag direction", () => {
	// Escape in the folder menu closes only the menu (stopPropagation), and Tab-out refocuses the trigger.
	assert.match(appJs, /e\.key === "Escape"\) \{ e\.preventDefault\(\); e\.stopPropagation\(\); closeOpenFolderMenu\(true\); return; \}/);
	assert.match(appJs, /e\.key === "Tab"\) \{ closeOpenFolderMenu\(true\); return; \}/);
	assert.doesNotMatch(appJs, /e\.key === "Tab"\) \{ closeOpenFolderMenu\(false\); return; \}/);
	// ArrowDown on the ⋯ trigger opens the menu.
	assert.match(appJs, /e\.key === "ArrowDown" && folderMenu\.hidden\) \{ e\.preventDefault\(\); more\.click\(\); \}/);
	// An open attach menu owns Escape ahead of the drawer/panel handler.
	assert.match(appJs, /if \(e\.key === "Escape" && !attachMenu\.hidden\) return;/);
	// Folder-header clicks are inert while searching (collapse renders forced-expanded then).
	assert.match(appJs, /if \(searching\) return; \/\/ during a search every group renders expanded/);
	// Dragging is off while searching, dragleave ignores moves within the row, drop lands direction-aware.
	assert.match(appJs, /row\.draggable = !searching;/);
	assert.match(appJs, /e\.relatedTarget instanceof Node && row\.contains\(e\.relatedTarget\)/);
	assert.match(appJs, /visible\.splice\(visible\.indexOf\(group\.folder\) \+ \(all\.indexOf\(dragged\) < all\.indexOf\(group\.folder\) \? 1 : 0\), 0, dragged\);/);
	// Chat rows drag within their folder (PLAN CHAT-REORDER): roots only, never the main chat, off
	// while searching, namespaced payload the folder drop ignores, one chat.order send per drop.
	assert.match(appJs, /if \(!child && c\.id !== appState\.mainChatId\) \{[\s\S]*?row\.draggable = !searching;/);
	assert.match(appJs, /type: "chat\.order", folder: group\.folder, chats: order/);
	assert.match(appJs, /dragged\.startsWith\("chat:"\)/);
	assert.match(appJs, /const rootIds = group\.chats\.filter\(\(\[x, isChild\]\) => !isChild/);
	// Enter in an empty search box opens nothing.
	assert.match(appJs, /if \(chatSearch\.value\.trim\(\) === ""\) return; \/\/ no query: Enter must not open the first chat overall/);
	// Unfiled (chat-<id>) rows offer no settings/rename/delete dead ends.
	// (The gear row button this test once guarded was removed on main 2026-12-18;
	// folder-pins-ui.test.ts asserts its absence.)
	assert.match(appJs, /const isUnfiled = \/\^chat-\\d\+\$\/\.test\(group\.folder\);/);
	assert.match(appJs, /if \(!isUnfiled\) folderMenuItem\("Folder settings"/);
	assert.match(appJs, /if \(!isUnfiled\) folderMenuItem\("Rename folder/);
	assert.match(appJs, /if \(!isUnfiled\) folderMenuItem\("Delete folder/);
	// Deleting a folder prunes its persisted collapsed/expanded state.
	assert.match(appJs, /function onFolderDeletedMessage\(msg\)[\s\S]*?collapsed\.delete\(msg\.folder\)[\s\S]*?expanded\.delete\(msg\.folder\)/);
});
