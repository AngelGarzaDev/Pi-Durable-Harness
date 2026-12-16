// PR1-5 identity pin: openHarness must return the exact settings instances passed in the optional
// bundle (so server and harness share one instance set), and must construct its own when omitted.
// Direct openHarness boot with fabricated temp-dir secrets (mirrors tests/explicit-stop-ws.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/lib/config.ts";
import { context, openHarness } from "../src/agent/harness.ts";
import { ReviewSettings } from "../src/agent/review.ts";
import { ThinkingSettings } from "../src/chats/thinking.ts";
import { KeepGoingSettings } from "../src/agent/keep-going-hook.ts";
import { BillionContextSettings } from "../src/extensions/billion-context/settings.ts";
import { DelegateSettings } from "../src/extensions/delegate/settings.ts";

function makeConfig(prefix: string) {
	const root = mkdtempSync(join(tmpdir(), prefix));
	const dataDir = join(root, "data");
	writeFileSync(join(root, "key"), "sk-ant-test-not-real\n");
	writeFileSync(join(root, "token"), "t".repeat(40) + "\n");
	writeFileSync(join(root, "runner_token"), "r".repeat(48) + "\n");
	writeFileSync(join(root, "master_key"), "ab".repeat(32) + "\n");
	const config = loadConfig({
		DATA_DIR: dataDir,
		ANTHROPIC_API_KEY_FILE: join(root, "key"),
		OPENAI_API_KEY_FILE: join(root, "no-openai-key"),
		META_API_KEY_FILE: join(root, "no-meta-key"),
		APP_TOKEN_FILE: join(root, "token"),
		RUNNER_TOKEN_FILE: join(root, "runner_token"),
		MASTER_KEY_FILE: join(root, "master_key"),
		RUNNER_URL: "http://127.0.0.1:9",
	});
	return config;
}

async function closeOpened(opened: Awaited<ReturnType<typeof openHarness>>): Promise<void> {
	try { await opened.mcp.stopAll(); } catch { /* mirror server shutdown: stop MCP, then sandbox, then harness */ }
	try { await opened.codemodeSandbox.close(); } catch { /* best-effort close in finally */ }
	try { await opened.harness.close(context); } catch { /* best-effort close in finally */ }
}

test("openHarness returns the bundled instances (strictEqual x5) and their updates are visible through the return", async () => {
	const config = makeConfig("pdw-harness-settings-bundle-");
	const bundle = {
		reviews: new ReviewSettings(config.dataDir),
		thinking: new ThinkingSettings(config.dataDir),
		keepGoing: new KeepGoingSettings(config.dataDir),
		billionContext: new BillionContextSettings(config.dataDir),
		delegates: new DelegateSettings(config.dataDir),
	};
	let opened: Awaited<ReturnType<typeof openHarness>> | undefined;
	try {
		opened = await openHarness({ config, folderOf: () => "", harnessSettings: bundle });
		assert.equal(opened.reviews, bundle.reviews, "reviews is the bundled instance");
		assert.equal(opened.thinking, bundle.thinking, "thinking is the bundled instance");
		assert.equal(opened.keepGoing, bundle.keepGoing, "keepGoing is the bundled instance");
		assert.equal(opened.billionContext, bundle.billionContext, "billionContext is the bundled instance");
		assert.equal(opened.delegates, bundle.delegates, "delegates is the bundled instance");
		bundle.reviews.update(1, { on: true });
		assert.equal(opened.reviews.isOn(1), true, "a bundle-side reviews update is visible via the returned instance");
		bundle.thinking.update(1, "high");
		assert.equal(opened.thinking.get(1), "high", "a bundle-side thinking update is visible via the returned instance");
	} finally {
		if (opened) await closeOpened(opened);
	}
});

test("openHarness without the bundle constructs its own defined, usable instances", async () => {
	const config = makeConfig("pdw-harness-settings-default-");
	let opened: Awaited<ReturnType<typeof openHarness>> | undefined;
	try {
		opened = await openHarness({ config, folderOf: () => "" });
		assert.ok(opened.reviews, "reviews defined");
		assert.ok(opened.thinking, "thinking defined");
		assert.ok(opened.keepGoing, "keepGoing defined");
		assert.ok(opened.billionContext, "billionContext defined");
		assert.ok(opened.delegates, "delegates defined");
		assert.equal(opened.reviews.isOn(1), false, "reviews usable");
		opened.reviews.update(1, { on: true });
		assert.equal(opened.reviews.isOn(1), true, "reviews update usable");
		assert.equal(opened.thinking.get(1), null, "thinking usable");
		opened.thinking.update(1, "low");
		assert.equal(opened.thinking.get(1), "low", "thinking update usable");
	} finally {
		if (opened) await closeOpened(opened);
	}
});
