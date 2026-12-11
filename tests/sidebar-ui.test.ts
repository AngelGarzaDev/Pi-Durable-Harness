// Sidebar markup + CSS + wiring (GUI Phase 5 Card 5B): brand row, chat search, folder
// picker as a select, Settings in the sidebar footer, 272px default width and amber
// waiting dots. Part 1 pins public/index.html + public/app.css; the last test pins the
// part 2 app.js wiring (picker options, sections, search, Ctrl+K, brand-dot mirror).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const css = readFileSync(new URL("../public/app.css", import.meta.url), "utf8");
const appJs = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");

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
	assert.match(css, /\.section-head \{[^}]*color: var\(--faint\);[^}]*font-size: \.72rem;/, ".section-head is a muted small heading for the Pinned/Folders sections");
});

test("the brand dot mirrors the header status dot colours per data-state", () => {
	assert.match(css, /#branddot \{/, "a #branddot rule exists");
	assert.match(css, /#branddot\[data-state="off"\] \{ background: var\(--faint\); \}/, "off is the same faint as #status");
	assert.match(css, /#branddot\[data-state="ok"\] \{ background: #4fb477; \}/, "ok is the same green as #status");
	assert.match(css, /#branddot\[data-state="error"\] \{ background: var\(--error-fg\); \}/, "error is the same red as #status");
	assert.match(css, /#status\[data-state="ok"\]::before \{ background: #4fb477; \}/, "#status ok green is the token being mirrored");
});

test("waiting dots are amber, not accent blue, and still pulse", () => {
	assert.match(css, /\.chat-attention-dot \{[^}]*background: var\(--attn\)/, "chat attention dot is amber");
	assert.match(css, /\.chat-attention-dot \{[^}]*animation: pdw-pulse/, "chat attention dot still blinks");
	assert.match(css, /\.folder-attention-dot \{[^}]*background: var\(--attn\)/, "folder attention dot is amber");
	assert.match(css, /\.folder-attention-dot \{[^}]*animation: pdw-pulse/, "folder attention dot still blinks");
	assert.match(css, /\.focus-dot \{[^}]*background: var\(--attn\)/, "focus-mode dot is amber");
	assert.doesNotMatch(css, /\.chat-attention-dot \{[^}]*background: var\(--accent\)/, "chat attention dot is no longer accent blue");
	assert.doesNotMatch(css, /\.folder-attention-dot \{[^}]*background: var\(--accent\)/, "folder attention dot is no longer accent blue");
});

test("app.js wires the sidebar: picker options, sections, search, Ctrl+K, brand dot and footer version (part 2)", () => {
	assert.match(appJs, /from "\.\/sidebar-view\.js"/, "app.js imports the sidebar-view helpers");
	for (const name of ["sidebarSections", "filterSidebarGroups", "folderOptions", "firstMatchId", "NEW_FOLDER_OPTION"]) assert.ok(appJs.includes(name), `app.js uses ${name}`);
	assert.ok(appJs.includes('sectionHead.className = "section-head"'), "renderChats emits section heads");
	assert.ok(appJs.includes('"No chats match"'), "renderChats shows the no-match line while searching");
	assert.ok(appJs.includes("pickerOptions.some"), "picker rebuild preserves a still-valid selection");
	assert.ok(appJs.includes("brandDot.dataset.state"), "setStatus mirrors the dot state onto the brand dot");
	assert.ok(appJs.includes("brandDot.title = text"), "setStatus mirrors the status text onto the brand dot title");
	assert.ok(appJs.includes("sideVersion.textContent = verText"), "showSettings fills the sidebar footer version with the About string");
	assert.ok(appJs.includes('chatSearch.addEventListener("input"'), "typing in the search box re-renders the list");
	assert.ok(appJs.includes("firstMatchId(filterSidebarGroups"), "Enter in the search box opens the first match");
	assert.match(appJs, /e\.key\.toLowerCase\(\) === "k"/, "Ctrl+K focuses the search box");
	assert.ok(appJs.includes("chatSearch.focus()") && appJs.includes("chatSearch.select()"), "Ctrl+K focuses and selects the search box");
	assert.ok(appJs.includes('prompt("Folder name for the new chat")'), "the + New folder… sentinel prompts for a name");
});
