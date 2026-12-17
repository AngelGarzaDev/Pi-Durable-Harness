// The runner side of the browser tool, as an HTTP client of the browser container (browser/server.ts).
// The browser container holds Chrome and has no workspace volume, so this module is the only place that knows
// both sides of the /workspace mapping:
// - upload: files under /workspace/... in the chat's scope are read here and sent as bytes (files[]), and the
//   argv path is rewritten to the relative path the browser container stages under its per-chat work dir.
// - screenshot/pdf/download: the argv path is likewise rewritten to a relative path; the browser container
//   returns the produced bytes as artifacts[], which are written into the chat's scope here.
// Confined chats are allowed: scopeBase is the chat folder, every read/write is checked against it (the caller
// supplies isAllowedHostPath, which re-checks the virtual path with the runner's scope guard), and the browser
// container itself never sees the workspace or any confinement information.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { checkBrowserArgs } from "./browser.js";
import { hasSymlinkComponent } from "./guard.js";

export const BROWSER_FILE_COMMANDS = new Set(["screenshot", "pdf", "download", "upload"]);
export const BROWSER_CLIENT_TIMEOUT_MS = 70_000;
const BROWSER_ARTIFACT_MAX = 8 * 1024 * 1024;
const VIRTUAL_ROOT = "/workspace";

// A safe relative path under a base dir: no absolute path, no empty, no ".." segment, no backslash/NUL.
export function safeRelativePath(name: unknown): string | undefined {
	if (typeof name !== "string" || name === "" || name.includes("\0") || name.includes("\\")) return undefined;
	if (isAbsolute(name)) return undefined;
	const parts = name.split("/");
	if (parts.some((p) => p === "" || p === "." || p === "..")) return undefined;
	return name;
}

// The host destination for an artifact name under baseHost, or undefined when it would escape baseHost.
export function artifactDest(baseHost: string, name: unknown): string | undefined {
	const rel = safeRelativePath(name);
	if (rel === undefined) return undefined;
	const dest = resolve(join(baseHost, rel));
	const base = resolve(baseHost);
	return dest === base || dest.startsWith(base + sep) ? dest : undefined;
}

export type BrowserClientResult = { ok: boolean; output: string; exitCode?: number };
type FileEntry = { name: string; data: string };

// Rewrites /workspace/... file arguments of screenshot/pdf/download/upload to relative paths, and for upload
// collects the file bytes from readHostFile. Returns an error output instead when a path is unusable.
export function planBrowserArgs(
	args: string[],
	readHostFile: (hostPath: string) => Buffer,
	baseHost: string,
	isAllowedHostPath?: (hostPath: string) => boolean,
	virtualBase: string = VIRTUAL_ROOT,
): { args: string[]; files: FileEntry[] } | { error: string } {
	const command = args[0]!;
	if (!BROWSER_FILE_COMMANDS.has(command)) return { args, files: [] };
	const files: FileEntry[] = [];
	const rewritten: string[] = [command];
	for (const arg of args.slice(1)) {
		const eq = arg.startsWith("--") && arg.includes("=") ? arg.indexOf("=") : -1;
		const prefix = eq >= 0 ? arg.slice(0, eq + 1) : "";
		const value = eq >= 0 ? arg.slice(eq + 1) : arg;
		if (value === VIRTUAL_ROOT || value.startsWith(VIRTUAL_ROOT + "/")) {
			// BUG-04: for a confined chat the virtual base is /workspace/<folder>, so /workspace/<folder>/shot.png
			// maps onto <folder>/shot.png. A path under bare /workspace but outside the chat folder is refused
			// instead of being joined onto the folder a second time (<folder>/<folder>/shot.png).
			if (virtualBase !== VIRTUAL_ROOT && !(value === virtualBase || value.startsWith(virtualBase + "/"))) {
				return { error: `browser file path is outside this chat's folder: ${value}` };
			}
			const rel = safeRelativePath(value.slice(virtualBase.length + 1));
			if (rel === undefined) return { error: `browser file path must name a file under /workspace: ${value}` };
			if (command === "upload") {
				const hostPath = join(baseHost, rel);
				if (isAllowedHostPath && !isAllowedHostPath(hostPath)) return { error: `browser upload file is outside this chat's folder: ${value}` };
				let bytes: Buffer;
				try {
					bytes = readHostFile(hostPath);
				} catch {
					return { error: `browser upload file not found: ${value}` };
				}
				if (bytes.length > BROWSER_ARTIFACT_MAX) return { error: `browser upload file is too large (at most ${BROWSER_ARTIFACT_MAX} bytes): ${value}` };
				files.push({ name: rel, data: bytes.toString("base64") });
			}
			rewritten.push(prefix + rel);
			continue;
		}
		if (value.startsWith("/") && !value.startsWith("@")) {
			return { error: `browser file paths must be inside /workspace: ${value}` };
		}
		// A relative path arg runs with the per-chat work dir as cwd in the browser container, so a ".."
		// segment would escape it (read/write outside the staged work dir). URLs and @refs are not paths.
		if (!/^https?:\/\//i.test(value) && !value.startsWith("@") && value.split("/").includes("..")) {
			return { error: `browser file path must not escape the work directory: ${value}` };
		}
		rewritten.push(arg);
	}
	return { args: rewritten, files };
}

export async function browserViaService(opts: {
	args: unknown;
	conversationId: string;
	baseHost: string;
	browserUrl: string;
	browserToken: string;
	isAllowedHostPath?: (hostPath: string) => boolean;
	virtualBase?: string;
	fetchImpl?: typeof fetch;
	readHostFile?: (hostPath: string) => Buffer;
	writeHostFile?: (hostPath: string, bytes: Buffer) => void;
}): Promise<BrowserClientResult> {
	const problem = checkBrowserArgs(opts.args);
	if (problem) return { ok: false, output: problem };
	if (!opts.browserToken) {
		return { ok: false, output: "the browser is not configured in the runner (browser_token secret missing). Create it with scripts/setup-secrets.sh, then recreate the runner (see docs/UPGRADING.md)." };
	}
	const args = opts.args as string[];
	const planned = planBrowserArgs(args, opts.readHostFile ?? ((p) => readFileSync(p)), opts.baseHost, opts.isAllowedHostPath, opts.virtualBase ?? VIRTUAL_ROOT);
	if ("error" in planned) return { ok: false, output: planned.error };
	let res: Response;
	try {
		res = await (opts.fetchImpl ?? fetch)(`${opts.browserUrl.replace(/\/$/, "")}/v1/browser`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: `Bearer ${opts.browserToken}` },
			body: JSON.stringify({ args: planned.args, conversationId: opts.conversationId, files: planned.files }),
			signal: AbortSignal.timeout(BROWSER_CLIENT_TIMEOUT_MS),
		});
	} catch (error) {
		return { ok: false, output: `browser failed: ${error instanceof Error ? error.message : String(error)}` };
	}
	let body: { ok?: boolean; output?: string; exitCode?: number; artifacts?: unknown };
	try {
		body = (await res.json()) as typeof body;
	} catch {
		return { ok: false, output: `browser failed: the browser container returned HTTP ${res.status} with no JSON answer` };
	}
	// Write artifact bytes into the chat's scope (traversal-safe; anything escaping the scope is skipped).
	const write = opts.writeHostFile ?? ((p: string, bytes: Buffer) => {
		// Phase 0 (BUG-09 extended to artifact writes): refuse a symlinked component BEFORE creating
		// parents through it, then re-check after mkdir that the real directory is still inside the base.
		if (hasSymlinkComponent(opts.baseHost, p)) throw new Error("artifact path escapes the chat folder");
		mkdirSync(dirname(p), { recursive: true });
		if (hasSymlinkComponent(opts.baseHost, p)) throw new Error("artifact path escapes the chat folder");
		// BUG-09: re-check after creating parents that the real directory is still inside the base (a symlinked
		// parent planted by the chat must not redirect the artifact write outside the chat folder).
		const realDir = realpathSync(dirname(p));
		const realBase = realpathSync(opts.baseHost);
		if (realDir !== realBase && !realDir.startsWith(realBase + sep)) throw new Error("artifact path escapes the chat folder");
		writeFileSync(p, bytes);
	});
	if (Array.isArray(body.artifacts)) {
		for (const artifact of body.artifacts) {
			if (!artifact || typeof artifact !== "object") continue;
			const { path, data } = artifact as { path?: unknown; data?: unknown };
			const dest = artifactDest(opts.baseHost, path);
			if (dest === undefined || typeof data !== "string") continue;
			if (opts.isAllowedHostPath && !opts.isAllowedHostPath(dest)) continue;
			const bytes = Buffer.from(data, "base64");
			if (bytes.length > BROWSER_ARTIFACT_MAX) continue;
			try {
				write(dest, bytes);
			} catch {
				// A failed artifact write must not hide the browser command's own output.
			}
		}
	}
	if (typeof body.output === "string" && body.output.length > 0) {
		return { ok: body.ok === true, output: body.output, ...(typeof body.exitCode === "number" ? { exitCode: body.exitCode } : {}) };
	}
	return { ok: false, output: "browser failed: the browser container returned no output" };
}
