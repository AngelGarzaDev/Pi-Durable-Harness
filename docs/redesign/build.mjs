// Applies the main-area redesign to public/index.html, or builds a static mockup of it.
//   node docs/redesign/build.mjs            writes docs/redesign/mockup.html (public/ is not touched)
//   node docs/redesign/build.mjs --apply    rewrites public/index.html in place
// It replaces whole regions found by anchor lines, and stops with an error if an anchor is missing,
// so it never half-applies. Run it once: after --apply the old anchors are gone and a second run fails.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dirname;
const root = join(here, "..", "..");
const apply = process.argv.includes("--apply");
const read = (name) => readFileSync(join(here, name), "utf8").replace(/\n$/, "").split("\n");

const cssFile = readFileSync(join(here, "main-area.css"), "utf8");
const css = (name) => {
	const m = cssFile.match(new RegExp(`/\\* @@section ${name} \\*/\\n([\\s\\S]*?)(?=\\n/\\* @@section |$)`));
	if (!m) throw new Error(`main-area.css has no section ${name}`);
	return m[1].replace(/\n+$/, "").split("\n");
};

let lines = readFileSync(join(root, "public", "index.html"), "utf8").split("\n");

// Replaces lines[start..end) where start is the first line matching `from` and end is the first later line matching `to`.
function replaceRegion(label, from, to, fresh) {
	const start = lines.findIndex(from);
	if (start < 0) throw new Error(`${label}: start anchor not found. Is the redesign already applied?`);
	const rel = lines.slice(start + 1).findIndex(to);
	if (rel < 0) throw new Error(`${label}: end anchor not found`);
	const end = start + 1 + rel;
	lines = [...lines.slice(0, start), ...fresh, ...lines.slice(end)];
	console.log(`${label}: replaced ${end - start} lines with ${fresh.length}`);
}
const starts = (text) => (l) => l.startsWith(text);
const is = (text) => (l) => l.trim() === text;

replaceRegion("CSS A (main column, header)", starts("/* main column */"), starts("/* The update bar must obey"), css("A"));
replaceRegion("CSS B (chat options popover)", starts("#instr, #chatsettings {"), starts(".keyrow {"), css("B"));
replaceRegion("CSS C (transcript, composer)", starts("/* notices and questions */"), starts("@media (max-width: 760px) {"), [...css("C"), ""]);
// The first "@media (max-width: 760px)" in the file belongs to the settings dialog; the one to replace is the last.
const lastMedia = lines.map((l, i) => (l.startsWith("@media (max-width: 760px) {") ? i : -1)).filter((i) => i >= 0).pop();
replaceRegion("CSS D (small screens)", (l, i) => i === lastMedia, starts("</style>"), css("D"));
replaceRegion("HTML header", is('<div id="top">'), (l) => l.includes('<dialog id="globaldlg"'), read("top.html"));
replaceRegion("HTML transcript and composer", is('<details id="instr">'), starts('<script type="module" src="chat-width.js">'), read("bottom.html"));

// Sign out moves into the Settings dialog header (it used to sit inside #status, where app.js overwrote it).
const closeBtn = '<button type="button" id="globalclose">Close</button>';
const closeAt = lines.findIndex((l) => l.includes(closeBtn));
if (closeAt < 0) throw new Error("Settings Close button not found");
lines[closeAt] = lines[closeAt].replace(closeBtn, `<span class="settings-head-actions"><button type="button" id="logout" class="linkish">Sign out</button> ${closeBtn}</span>`);
console.log("Sign out: moved next to the Settings Close button");

let html = lines.join("\n");
for (const id of ["top", "title", "status", "chatsettings", "instrform", "transcript", "notice", "working", "questions", "f", "msg", "actions", "logout", "globalbtn"]) {
	const n = html.split(`id="${id}"`).length - 1;
	if (n !== 1) throw new Error(`expected exactly one id="${id}", found ${n}`);
}

if (apply) {
	writeFileSync(join(root, "public", "index.html"), html);
	console.log("wrote public/index.html");
} else {
	html = html
		.replace('<script type="module" src="chat-width.js"></script>\n', "")
		.replace('<script type="module" src="app.js"></script>', `<script src="mock.js?v=${Date.now()}"></script>`);
	if (!html.includes("mock.js")) throw new Error("could not swap app.js for mock.js");
	writeFileSync(join(here, "mockup.html"), html);
	console.log("wrote docs/redesign/mockup.html (open it in a browser; add #busy, #options, #empty to the URL for other states)");
}
