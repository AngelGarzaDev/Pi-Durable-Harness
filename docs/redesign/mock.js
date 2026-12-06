// Sample data for docs/redesign/mockup.html. Not shipped. The two functions marked COPY are the ones to move into
// public/app.js and public/tool-view.js (see MAIN-AREA-REDESIGN.md, step 4); everything else here is a stand-in.
const out = document.getElementById("transcript");
const openTools = new Set(["4:0"]);
const ws = { send() {} };
const follow = true;
let lastTop = 0;
const renderMarkdown = (t) => t;
const enhanceCode = () => {};
const speakButton = () => "";
const items = (e) => e.items;

// COPY (public/tool-view.js): the one-line text shown on a closed tool row.
function toolSummary(text, max = 160) {
	const line = String(text ?? "").split("\n").map((l) => l.trim()).find((l) => l) ?? "";
	return line.length > max ? line.slice(0, max) + "…" : line;
}

// COPY (public/app.js): one tool call or result as a one-line row that opens to the full text.
function renderToolRow(it) {
	const row = document.createElement("details");
	row.className = `tool ${it.cls}`;
	const head = document.createElement("summary");
	const kind = document.createElement("span");
	kind.className = "tool-kind";
	kind.textContent = it.label;
	const sum = document.createElement("span");
	sum.className = "tool-sum";
	sum.textContent = toolSummary(it.text);
	head.append(kind, sum);
	const body = document.createElement("pre");
	body.className = "tool-pre";
	row.append(head, body);
	// The full text is only put in the page while the row is open, so long results cost nothing when closed.
	const paint = () => { body.textContent = row.open ? it.text : ""; };
	row.open = openTools.has(it.key);
	paint();
	row.addEventListener("toggle", () => {
		if (row.open) openTools.add(it.key);
		else openTools.delete(it.key);
		paint();
	});
	return row;
}

// COPY (public/app.js): replaces render().
function render(entries) {
	const top = out.scrollTop;
	out.textContent = "";
	for (const e of entries) {
		const list = items(e);
		if (list.length === 0) continue;
		// One box per entry, so the branch button can sit under the whole entry and show on hover.
		const box = document.createElement("div");
		box.className = "entry" + (e.kind === "pi.user" ? " entry-user" : "") + (list.at(-1).key ? " entry-tools" : "");
		for (const it of list) {
			if (it.key) {
				box.appendChild(renderToolRow(it));
				continue;
			}
			const div = document.createElement("div");
			div.className = it.cls;
			if (it.cls === "assistant") {
				const role = document.createElement("div");
				role.className = "role";
				role.textContent = it.label;
				const body = document.createElement("div");
				body.className = "md";
				body.innerHTML = renderMarkdown(it.text);
				enhanceCode(body);
				div.append(role, body);
				if (it.speak) div.append(speakButton(it.text));
			} else div.textContent = it.cls === "review" || it.cls === "user" ? it.text : it.text ? `${it.label}: ${it.text}` : it.label;
			box.appendChild(div);
		}
		if ((e.kind === "pi.user" || e.kind === "pi.assistant") && Array.isArray(e.model) && e.model.length) {
			const actions = document.createElement("div");
			actions.className = "entry-actions";
			const b = document.createElement("button");
			b.className = "branch";
			b.textContent = "Branch from here";
			b.title = "Start a new chat with the history up to this message";
			b.onclick = () => {
				if (confirm("Start a new chat that copies the history up to this message?")) ws.send(JSON.stringify({ type: "fork", entryId: e.id }));
			};
			actions.appendChild(b);
			box.appendChild(actions);
		}
		out.appendChild(box);
	}
	// Rebuilding the transcript clears it, so a reader who scrolled up gets their old position back (no smooth animation).
	if (follow) out.scrollTop = out.scrollHeight;
	else out.scrollTo({ top, behavior: "instant" });
	lastTop = out.scrollTop;
}

// ---- stand-in data below ----
const long = Array.from({ length: 14 }, (_, i) => `${String(i + 1).padStart(2)}  import { thing${i} } from "./thing${i}.ts";`).join("\n");
const sample = [
	{ id: 1, kind: "pi.user", model: [1], items: [{ cls: "user", label: "you", text: "Add a health check endpoint to the server and write a test for it." }] },
	{ id: 2, kind: "pi.assistant", model: [1], items: [
		{ cls: "assistant", label: "claude", text: "<p>I'll read the server first, then add the route and a test.</p>" },
		{ cls: "tool-call", label: "call read", text: '{"path":"src/server.ts","offset":1,"limit":80}', key: "2:1" },
	] },
	{ id: 3, kind: "pi.tool", model: [1], items: [{ cls: "tool-result", label: "result read", text: long, key: "3:0" }] },
	{ id: 4, kind: "pi.assistant", model: [1], items: [{ cls: "tool-call", label: "call edit", text: '{"path":"src/server.ts","edits":[{"oldText":"// routes","newText":"// routes\\nif (url.pathname === \\"/healthz\\") return ok(res);"}]}', key: "4:0" }] },
	{ id: 5, kind: "pi.tool", model: [1], items: [{ cls: "tool-result", label: "result edit", text: "Applied 1 edit to src/server.ts", key: "5:0" }] },
	{ id: 6, kind: "pi.assistant", model: [1], items: [{ cls: "tool-call", label: "call bash", text: '{"command":"npm test -- tests/health.test.ts"}', key: "6:0" }] },
	{ id: 7, kind: "pi.tool", model: [1], items: [{ cls: "tool-error", label: "result bash (error)", text: "1 failing\n  expected 200, got 404", key: "7:0" }] },
	{ id: 8, kind: "pi.assistant", model: [1], items: [{ cls: "tool-call", label: "call bash", text: '{"command":"npm test -- tests/health.test.ts"}', key: "8:0" }] },
	{ id: 9, kind: "pi.tool", model: [1], items: [{ cls: "tool-result", label: "result bash", text: "1 passing", key: "9:0" }] },
	{ id: 10, kind: "pi.assistant", model: [1], items: [{ cls: "assistant", label: "claude", text: '<p>Done. The route was registered after the auth gate at first, which is why the first run got a 404.</p><ul><li>Added <code>GET /healthz</code> in <code>src/server.ts</code></li><li>New test in <code>tests/health.test.ts</code></li></ul><div class="codewrap"><pre><code>$ curl -s http://127.0.0.1:8787/healthz\nok</code></pre></div>' }] },
	{ id: 11, kind: "pi.review", items: [{ cls: "review", label: "", text: "Review: PASS. The route answers before the login check and the test covers it." }] },
	{ id: 12, kind: "pi.compaction", items: [{ cls: "other", label: "pi.compaction", text: "" }] },
	{ id: 13, kind: "pi.user", model: [1], items: [{ cls: "user", label: "you", text: "Thanks. Now add the same check to the runner." }] },
];
const state = location.hash;
document.getElementById("title").textContent = "Health check endpoint";
const status = document.getElementById("status");
status.textContent = "connected · folder demo-project";
status.dataset.state = "ok";
for (const [id, label] of [["thinkingchat", "Global (off)"], ["reviewer", "Same as chat"]]) document.getElementById(id).appendChild(new Option(label, ""));
document.getElementById("chatlist").innerHTML = '<div class="folder-row"><button class="folder">▾ demo-project</button></div><div class="chat-row"><button class="chat in-folder active">Health check endpoint</button></div><div class="chat-row"><button class="chat in-folder">Fix login lockout</button></div><div class="chat-row"><button class="chat">Main chat</button></div>';
if (!state.includes("empty")) render(sample);
if (state.includes("busy")) {
	document.body.classList.add("busy");
	document.getElementById("working").hidden = false;
	document.getElementById("workingtext").textContent = "Working… running bash";
}
if (state.includes("notice")) {
	const n = document.getElementById("notice");
	n.hidden = false;
	n.textContent = "Stopped after 20 tool rounds. Raise Max tool rounds in settings to continue.";
}
if (state.includes("options")) document.getElementById("chatsettings").open = true;
document.getElementById("f").onsubmit = (e) => e.preventDefault();
