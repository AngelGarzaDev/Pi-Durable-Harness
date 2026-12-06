// Live check of keep-going with a REALISTIC multi-step task (dev only, one claude-haiku-5-5 chat).
// Folder sbx-alpha, Orchestrator on, Keep Going on (maxContinues 3). The task takes several tool steps;
// the model should end its final message with a last line containing only DONE and the loop should stop
// with reason "done" and no [Keep going] continuation. Prints every transcript entry.
// Usage: APP_TOKEN_FILE=secrets/app_token node scripts/live-keep-going-task.mjs
import WebSocket from "ws";
import { readFileSync } from "node:fs";
const base = process.env.APP_URL ?? "http://127.0.0.1:8787";
const token = readFileSync(process.env.APP_TOKEN_FILE ?? "secrets/app_token", "utf8").trim();
const folder = process.env.KG_CHECK_FOLDER ?? "sbx-alpha";
const login = await fetch(base + "/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
const cookie = login.headers.get("set-cookie").split(";")[0];
const ws = new WebSocket(base.replace(/^http/, "ws") + "/ws", { headers: { cookie } });
let view = null; const errors = [];
ws.on("message", (d) => { const m = JSON.parse(d); if (m.type === "view") view = m.view; if (m.type === "error") errors.push(m.message); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (o) => ws.send(JSON.stringify(o));
await new Promise((r) => ws.on("open", r)); await wait(1500);
send({ type: "new", folder }); await wait(2000);
send({ type: "settings", modelId: "claude-haiku-5-5", contextLimit: 100000, maxTurns: 20 }); await wait(1500);
send({ type: "workspace-config", folder, config: { orchestrator: true } }); await wait(2000);
send({ type: "keepgoing", on: true, maxContinues: 3 }); await wait(2000);
send({ type: "submit", content: "Create a file kg-a.txt containing the single word alpha, and a file kg-b.txt containing the single word beta. Then read both files back and report what each one contains." });
// Poll until a keep-going-stop entry lands (or 6 minutes pass).
for (let i = 0; i < 72; i++) {
	await wait(5000);
	if ((view?.entries ?? []).some((e) => e.kind === "keep-going-stop")) break;
}
for (const e of view?.entries ?? []) {
	if (e.kind === "pi.tool-result" || e.kind === "pi.system") continue;
	const body = (e.model ?? []).map((x) => (typeof x.content === "string" ? x.content : (x.content ?? []).map((b) => b.text ?? b.name ?? JSON.stringify(b.input ?? "")).join(""))).join(" | ");
	console.log(e.kind, "::", body.slice(0, 500), e.data ? JSON.stringify(e.data).slice(0, 200) : "");
}
console.log("order:", (view?.entries ?? []).map((e) => e.kind.replace("pi.", "")).join(" > "));
console.log("errors:", JSON.stringify(errors));
ws.close();
