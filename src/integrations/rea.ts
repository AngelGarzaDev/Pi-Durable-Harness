// REA (rea-agents) as a built-in MCP server named "rea", for static JavaScript/Electron analysis.
// It is a RUNNER stdio server (like the other stdio servers), not an app builtin: the runner is the only
// container that sees the workspace volume, holds no credentials, and sandboxes the process with bwrap.
// REA is installed in the runner image only (Dockerfile: npm -g into /usr/local, which the MCP sandbox
// read-only-binds via NODE_RO in runner/mcp.ts), so /app/node_modules is never needed inside the sandbox.
// It is NOT a package.json dependency: the deps stage is shared, so adding it there would also bloat the app
// image with ~229 MB it never uses. REA is MIT; this repo is AGPL-3.0-or-later, so it stays an external
// pinned subprocess (same boundary as pi-web-access), never vendored.
import type { BuiltinServer } from "./mcp.js";

export const REA_SERVER = "rea";
export const REA_VERSION = "7.0.0";
// Where `npm install -g rea-agents@7.0.0` puts the MCP entry point in the runner image (/usr/local is in NODE_RO).
export const REA_SCRIPT = "/usr/local/lib/node_modules/rea-agents/scripts/rea.mjs";
// Large Electron apps can take minutes; the 60 s default would kill a real analysis. 10 minutes, per server.
export const REA_TIMEOUT_MS = 600_000;

/**
 * Static JavaScript/Electron tools only (allowlist, like the ssh host tools in src/integrations/mcp.ts). REA advertises 274 MCP tools
 * (verified by a tools/list spike, 2026-12-08); exposing all of them would flood the model's tool schema.
 * Excluded on purpose: capture, observe and runtime tools (they execute or attach to a live app), native
 * tools (need Hopper/Ghidra/IDA — out of scope for the JS-only slice), and analyze_web_bundle (needs a
 * browser/network). Every allowed name fits the 64-char model tool name limit (mcp__rea__<tool>).
 * NOTE (2026-12-08): `analyze` and `capabilities` are CLI-only commands, not MCP tools — a live
 * `tools/list` in the runner does not advertise them, so the original 16-entry list held two inert
 * names and the effective set was always 14. They are dropped here so the allowlist matches reality.
 */
export const REA_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
	"analyze_javascript_application",
	"compare_application_versions",
	"compare_artifacts",
	"compare_javascript_export_shapes",
	"compare_source_to_bundle",
	"extract_artifact",
	"get_evidence_bundle",
	"inspect_analysis_settings",
	"inspect_analysis_view",
	"inspect_artifact",
	"open_binary",
	"recover_javascript_sources",
	"trace_feature",
	"trace_javascript_semantics",
]);

export function reaServer(): BuiltinServer {
	return {
		name: REA_SERVER,
		command: "node",
		args: [REA_SCRIPT, "mcp"],
		// HOME must be writable: the runner rootfs is read-only and the MCP default HOME is the workspace
		// folder, which would pollute the user's folder. /tmp is tmpfs in the sandbox and the runner.
		// No internet: REA is pinned in the image, so no download is ever needed (egress stays off).
		env: {
			PATH: "/usr/local/bin:/usr/bin:/bin",
			HOME: "/tmp/rea-home",
		},
		description: `Static JavaScript/Electron analysis (REA rea-agents ${REA_VERSION}, runs in the runner)`,
		runner: true,
		allowedTools: REA_ALLOWED_TOOLS,
		timeoutMs: REA_TIMEOUT_MS,
	};
}

/**
 * Short guidance for the model, appended to its instructions when REA is enabled for a chat (src/agent/harness.ts).
 * Derived from REA's own skill (reverse-engineer-anything) routing, written in our words: the tools alone
 * do not tell the model which door to knock on. Kept short on purpose — REA's full skill is not vendored.
 */
export const REA_INSTRUCTIONS = `Reverse-engineering (REA) tools (mcp__rea__*), static analysis only:
- Point them at an extracted JS/Electron directory or an .asar inside this chat's folder, with an absolute path.
- Start with analyze_javascript_application for an extracted JS/Electron directory or an .asar. It returns a summary Evidence record with an evidence_id; the complete Evidence can be hundreds of MB, so never ask for complete output.
- Page through results with inspect_analysis_view using the summary's parent_evidence_id; copy source_paths exactly from the inventory, never invent host paths.
- inspect_artifact inventories a file/directory/archive without running it. open_binary binds a target for inspect_artifact.
- REA never executes the target app. Do not use capture/observe/runtime tools (they are not enabled here).
- Cite the evidence_id and the limitations/unknowns in your answer; if REA says a fact is unverified, say so.
- Retained Evidence lives in the REA session: a runner restart loses it, but Evidence saved to a file can be re-read with inspect_analysis_view {source:{kind:"evidence-file",path:...}}.`;
