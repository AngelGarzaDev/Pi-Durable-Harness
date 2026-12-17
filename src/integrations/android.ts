// Android SDK/Gradle as a built-in MCP server named "android", for build-only v1: Gradle build/test, no device/emulator tools.
// It is a RUNNER stdio server (like REA in src/integrations/rea.ts): the runner image holds adb-mcp (iksnerd/adb-mcp) and the
// Android SDK + JDK 17 (Dockerfile runner stage), so /app/node_modules is never needed inside the sandbox.
// Upstream is external and pinned (binary + SDK under /usr, visible read-only via the sandbox SYSTEM_RO /usr and
// NODE_RO /usr/local); it is not vendored and not a package.json dependency.
import type { BuiltinServer } from "./mcp.js";

export const ANDROID_SERVER = "android";
export const ANDROID_MCP_VERSION = "0.25.0";
// Where the pinned adb-mcp binary sits in the runner image (Dockerfile).
export const ADB_MCP_BIN = "/usr/local/bin/adb-mcp";
// Android SDK root in the runner image (cmdline-tools, platform-tools, build-tools, platforms).
export const ANDROID_HOME = "/usr/lib/android-sdk";
// Gradle builds and test runs can take minutes; the 60 s default would kill a real build. 10 minutes, per server.
export const ANDROID_TIMEOUT_MS = 600_000;

/**
 * Gradle build/test tools only (allowlist, like the ssh host tools in src/integrations/mcp.ts and REA_ALLOWED_TOOLS).
 * adb-mcp v0.25.0 advertises 81 tools (verified by a tools/list spike, 2026-12-09); device/emulator/ADB tools are
 * excluded on purpose: v1 is build-only, so no device or emulator is available. Every allowed name fits the
 * 64-char model tool name limit (mcp__android__<tool>, max 39 with the prefix).
 */
export const ANDROID_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
	"build_status",
	"cancel_build",
	"doctor",
	"get_coverage_report",
	"get_file_coverage",
	"gradle_build",
	"gradle_project_properties",
	"list_gradle_projects",
	"list_gradle_tasks",
	"list_gradle_variants",
	"run_unit_tests",
	"session_clear_defaults",
	"session_set_defaults",
	"session_show_defaults",
]);

export function androidServer(): BuiltinServer {
	return {
		name: ANDROID_SERVER,
		command: ADB_MCP_BIN,
		args: [],
		// ANDROID_HOME points at the SDK in the image. HOME/GRADLE_USER_HOME must be writable: the runner rootfs
		// is read-only and the MCP default HOME is the workspace folder, which would pollute the user's folder.
		// /tmp is tmpfs in the sandbox and the runner. No credentials in the env.
		env: {
			PATH: "/usr/local/bin:/usr/bin:/bin",
			HOME: "/tmp/android-home",
			GRADLE_USER_HOME: "/tmp/android-home/.gradle",
			ANDROID_HOME,
			ANDROID_SDK_ROOT: ANDROID_HOME,
		},
		description: `Android Gradle build/test (adb-mcp ${ANDROID_MCP_VERSION}, SDK + JDK 17 in the runner; build-only, no device/emulator)`,
		runner: true,
		// Internet on: Gradle needs to download dependencies/plugins at build time (the SDK and JDK are pinned in
		// the image, but project dependencies are not). The runner sandbox egress is the filtered 80/443 proxy.
		internet: true,
		allowedTools: ANDROID_ALLOWED_TOOLS,
		timeoutMs: ANDROID_TIMEOUT_MS,
	};
}

/**
 * Short guidance for the model, appended to its instructions when Android is enabled for a chat (src/agent/harness.ts).
 * Derived from the allowed tool names, written in our words: the tools alone do not tell the model the build-only
 * boundary or that Gradle downloads need the internet switch that is already on for this server.
 */
export const ANDROID_INSTRUCTIONS = `Android Gradle tools (mcp__android__*), build-only (no device or emulator):
- Point them at an Android/Gradle project inside this chat's folder, with an absolute path.
- Start with list_gradle_projects/list_gradle_tasks to see what the project offers, then gradle_build; a long build returns while it runs, so poll build_status and use cancel_build to stop it.
- run_unit_tests runs the project's unit tests; get_coverage_report/get_file_coverage read coverage afterwards.
- session_set_defaults/session_show_defaults/session_clear_defaults pin project defaults for later calls in this chat.
- doctor reports SDK/JDK problems; its output is a diagnosis, not a fix.
- Gradle downloads dependencies at build time (this server has network for that); the SDK and JDK are already in the runner image.
- adb-mcp never runs code on a device here: device/emulator tools are not enabled, so do not ask for install/run-on-device steps.`;
