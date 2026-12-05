// Live check for goal 13.5 (dev only, one claude-haiku-5-5 call). Creates a chat in folder "sshlive-check",
// enables the ssh-lab MCP server for that folder, asks the model to run `hostname` on lab with remote_exec, then
// switches ssh-lab off for the folder and reads the folder reply (no second model call) to confirm it is off.
// Usage: APP_TOKEN_FILE=secrets/app_token node scripts/live-ssh-check.mjs
import WebSocket from "ws";
import { readFileSync } from "node:fs";
const base = process.env.APP_URL ?? "http://127.0.0.1:8787";
const token = readFileSync(process.env.APP_TOKEN_FILE ?? "secrets/app_token", "utf8").trim();
const folder = process.env.SSH_CHECK_FOLDER ?? "sshlive-check";
const login = await fetch(base + "/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }) });
const cookie = login.headers.get("set-cookie").split(";")[0];
const ws = new WebSocket(base.replace(/^http/, "ws") + "/ws", { headers: { cookie } });
let view = null; const errors = []; const replies = [];
ws.on("message", (d) => {
	const m = JSON.parse(d);
	if (m.type === "view") view = m.view;
	if (m.type === "error") errors.push(m.message);
	if (m.type === "workspace" || m.type === "workspace-config" || m.type === "mcp") replies.push(m);
});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (o) => ws.send(JSON.stringify(o));
await new Promise((r) => ws.on("open", r)); await wait(1500);
send({ type: "new", folder }); await wait(2000);
send({ type: "settings", modelId: "claude-haiku-5-5", contextLimit: 100000, maxTurns: 6 }); await wait(1500);
send({ type: "workspace-config", folder, config: { enabledMcp: ["ssh-lab"] } }); await wait(2500);
const on = replies.filter((r) => r.type === "workspace-config" || r.type === "workspace").at(-1);
console.log("after enable:", JSON.stringify(on ?? null).slice(0, 600));
send({ type: "submit", content: "Use the remote_exec tool of the ssh-lab server to run `hostname` on the lab machine. Reply with only the command output." });
await wait(90000);
for (const e of view.entries) {
	const kind = e.kind.replace("pi.", "");
	if (kind === "system") continue;
	const body = (e.model ?? []).map((x) => (typeof x.content === "string" ? x.content : (x.content ?? []).map((b) => b.text ?? b.name ?? "").join(""))).join(" | ");
	console.log(kind, "::", body.slice(0, 300), e.data ? JSON.stringify(e.data).slice(0, 300) : "");
}
send({ type: "workspace-config", folder, config: { enabledMcp: [] } }); await wait(2500);
const off = replies.filter((r) => r.type === "workspace-config" || r.type === "workspace").at(-1);
console.log("after disable:", JSON.stringify(off ?? null).slice(0, 600));
console.log("errors:", JSON.stringify(errors));
ws.close();
