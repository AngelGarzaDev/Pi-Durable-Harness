// Live check of the browser tool (Goal 13.6, dev only, one claude-haiku-5-5 chat, a few cents).
// The chat is in folder sbx-alpha with Orchestrator and Browser ON. It is asked to open https://example.com with
// the browser tool and quote what it finds. Prints every transcript entry so the outcome can be checked by eye.
// Usage: APP_TOKEN_FILE=secrets/app_token node scripts/live-browser-check.mjs
import WebSocket from "ws";
import { readFileSync } from "node:fs";
const base = process.env.APP_URL ?? "http://127.0.0.1:8787";
const token = readFileSync(process.env.APP_TOKEN_FILE ?? "secrets/app_token", "utf8").trim();
const folder = process.env.BROWSER_CHECK_FOLDER ?? "sbx-alpha";
const login = await fetch(base + "/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
const cookie = login.headers.get("set-cookie").split(";")[0];
const ws = new WebSocket(base.replace(/^http/, "ws") + "/ws", { headers: { cookie } });
let view = null; const errors = [];
ws.on("message", (d) => {
	const m = JSON.parse(d);
	if (m.type === "view") view = m.view;
	if (m.type === "error") errors.push(m.message);
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (o) => ws.send(JSON.stringify(o));
await new Promise((r) => ws.on("open", r)); await wait(1500);
send({ type: "new", folder }); await wait(2000);
send({ type: "settings", modelId: "claude-haiku-5-5", contextLimit: 100000, maxTurns: 8 }); await wait(1500);
send({ type: "workspace-config", folder, config: { orchestrator: true, browser: true } }); await wait(2000);
send({ type: "submit", content: "Use the browser tool: open https://example.com, then snapshot -i. Quote the page title and the link text you find, then say DONE." });
// Poll until the reply lands (or 5 minutes pass), instead of a fixed wait.
for (let i = 0; i < 60; i++) {
	await wait(5000);
	const text = JSON.stringify(view?.entries ?? []);
	if (text.includes("DONE")) break;
}
for (const e of view?.entries ?? []) {
	const kind = e.kind.replace("pi.", "");
	if (kind === "system") continue;
	const body = (e.model ?? []).map((x) => (typeof x.content === "string" ? x.content : (x.content ?? []).map((b) => b.text ?? b.name ?? JSON.stringify(b.input ?? "")).join(""))).join(" | ");
	console.log(kind, "::", body.slice(0, 600), e.data ? JSON.stringify(e.data).slice(0, 300) : "");
}
console.log("errors:", JSON.stringify(errors));
ws.close();
