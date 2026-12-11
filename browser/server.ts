// Browser container: holds Chrome (via runner/browser.ts) and nothing else. No workspace volume, no secrets except
// its own browser_token, and (Phase 1) no direct route out: Chrome is launched with the egress service as its
// proxy (EGRESS_PROXY_URL, set here from the service environment, never from model args), so redirects and
// in-page links pass the same filter as every other agent request. The runner is the only
// caller: it validates args, rewrites /workspace file paths to relative paths, stages upload bytes here as files[],
// and writes artifacts[] back into the chat's scope. This wrapper revalidates, stages, runs, and collects artifacts.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { runBrowser, checkBrowserArgs, sessionForConversation } from "../runner/browser.js";
import { safeRelativePath } from "../runner/browser-client.js";
import { bearerMatches } from "../runner/guard.js";

const PORT = Number(process.env.BROWSER_PORT ?? 7000);
const HOST = process.env.BROWSER_HOST ?? "0.0.0.0";
const WORK_BASE = process.env.BROWSER_WORK_BASE ?? "/tmp/agent-browser-work";
const MAX_BODY = 16 * 1024 * 1024;
const ARTIFACT_MAX = 8 * 1024 * 1024;
const MAX_ARTIFACTS = 10;

function readToken(): string {
  const file = process.env.BROWSER_TOKEN_FILE ?? "/run/secrets/browser_token";
  try { return readFileSync(file, "utf8").trim(); } catch { return process.env.BROWSER_TOKEN ?? ""; }
}
const TOKEN = readToken();
if (TOKEN.length < 32) console.error("browser: browser_token missing/short; requests will be refused until it is set");

function snapshot(dir: string, out = new Map<string, string>()): Map<string, string> {
  let entries: string[] = [];
  try { entries = readdirSync(dir); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e);
    try {
      const st = statSync(p);
      if (st.isDirectory()) snapshot(p, out);
      else if (st.isFile() && st.size <= ARTIFACT_MAX) out.set(relative(dir, p).split(sep).join("/"), createHash("sha256").update(readFileSync(p)).digest("hex"));
    } catch { /* ignore racing files */ }
  }
  return out;
}

async function handleBrowser(body: any) {
  const args = Array.isArray(body?.args) ? body.args : [];
  const problem = checkBrowserArgs(args);
  if (problem) return { ok: false, output: problem };
  const conversationId = typeof body?.conversationId === "string" ? body.conversationId : "unknown";
  const session = sessionForConversation(conversationId);
  const work = join(WORK_BASE, session);
  mkdirSync(work, { recursive: true });
  const files = Array.isArray(body?.files) ? body.files : [];
  for (const f of files) {
    const rel = safeRelativePath(f?.name);
    if (rel === undefined || typeof f?.data !== "string") return { ok: false, output: `browser upload file name not allowed: ${String(f?.name)}` };
    const bytes = Buffer.from(f.data, "base64");
    if (bytes.length > ARTIFACT_MAX) return { ok: false, output: "browser upload file too large" };
    const dest = join(work, rel);
    mkdirSync(join(dest, ".."), { recursive: true });
    writeFileSync(dest, bytes);
  }
  const before = snapshot(work);
  const r = await runBrowser({ args: args as string[], conversationId, cwd: work, proxyServer: process.env.EGRESS_PROXY_URL?.trim() || "http://egress:3128" });
  const after = snapshot(work);
  const artifacts: { path: string; data: string }[] = [];
  for (const [rel, hash] of after) {
    if (before.get(rel) === hash) continue;
    if (artifacts.length >= MAX_ARTIFACTS) break;
    try { artifacts.push({ path: rel, data: readFileSync(join(work, rel)).toString("base64") }); } catch { /* skip */ }
  }
  if (args[0] === "close") removeWorkDir(work);
  return { ok: r.ok, output: r.output, ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), artifacts };
}

// BUG-16: a close ends the session, so its per-chat work dir goes too (the HOME is removed runner-side).
// Done after artifact collection (close produces none); sweepStaleWorkDirs covers leftovers from a previous process.
function removeWorkDir(work: string): void {
  try { rmSync(work, { recursive: true, force: true }); } catch { /* best effort */ }
}
function sweepStaleWorkDirs(): void {
  try {
    for (const entry of readdirSync(WORK_BASE)) {
      try { rmSync(join(WORK_BASE, entry), { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } catch { /* WORK_BASE may not exist yet */ }
}

sweepStaleWorkDirs();
createServer(async (req, res) => {
  const send = (code: number, obj: unknown) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  try {
    const url = new URL(req.url ?? "/", "http://browser");
    if (req.method === "GET" && url.pathname === "/healthz") return send(200, { ok: true });
    if (!TOKEN || !bearerMatches(req.headers.authorization, TOKEN)) return send(401, { error: "unauthorized" });
    if (req.method !== "POST" || url.pathname !== "/v1/browser") return send(404, { error: "not found" });
    let len = 0; const chunks: Buffer[] = [];
    for await (const c of req) { len += (c as Buffer).length; if (len > MAX_BODY) { req.destroy(); return; } chunks.push(c as Buffer); }
    let body: any; try { body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return send(400, { ok: false, output: "invalid JSON" }); }
    return send(200, await handleBrowser(body));
  } catch (e) {
    console.error("browser error:", e);
    if (!res.headersSent) send(500, { ok: false, output: "browser error" });
  }
}).listen(PORT, HOST, () => console.log(`browser listening on ${HOST}:${PORT}`));
