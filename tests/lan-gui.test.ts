import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSettings, loadSettings, resolveLanAllowSave, writeSettingsFile, type ChatSettings } from "../src/chats/settings.js";
import { egressAllowFilePath, restoreEgressAllowFile, snapshotEgressAllowFile, writeEgressAllowFile } from "../src/lib/egress-allow-file.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const info = { id: "m", name: "Model", contextWindow: 200000 };
const base: ChatSettings = { modelId: "m", contextLimit: 50000, maxTurns: 10 };

test("LAN-GUI settings: lanAllowCidrs validated by checkSettings and preserved by loadSettings", () => {
	assert.equal(checkSettings(base, info), undefined);
	assert.equal(checkSettings({ ...base, lanAllowCidrs: "192.168.0.0/16, 10.0.0.0/8" }, info), undefined);
	assert.equal(checkSettings({ ...base, lanAllowCidrs: "" }, info), undefined, "saved empty is public-only, not an error");
	assert.match(checkSettings({ ...base, lanAllowCidrs: "bogus" }, info) ?? "", /LAN ranges: invalid EGRESS_ALLOW_CIDRS entry: bogus/);
	assert.match(checkSettings({ ...base, lanAllowCidrs: "10.0.0.0/99" }, info) ?? "", /invalid EGRESS_ALLOW_CIDRS entry/);
	const dir = mkdtempSync(join(tmpdir(), "pdw-lan-settings-"));
	try {
		writeSettingsFile(dir, { modelId: "m", contextLimit: 50000, maxTurns: 10, lanAllowCidrs: "192.168.0.0/16" });
		assert.equal(loadSettings(dir)?.lanAllowCidrs, "192.168.0.0/16", "saved ranges survive loadSettings field picking");
		writeSettingsFile(dir, { modelId: "m", contextLimit: 50000, maxTurns: 10, lanAllowCidrs: "" });
		assert.equal(loadSettings(dir)?.lanAllowCidrs, "", "saved empty survives as empty, not absent");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("LAN-GUI allow file writer: atomic content, empty clears, no temp leftovers", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-lan-file-"));
	try {
		const path = join(dir, "sub", "allow.txt");
		writeEgressAllowFile(path, "192.168.0.0/16");
		assert.equal(readFileSync(path, "utf8"), "192.168.0.0/16\n");
		writeEgressAllowFile(path, "10.0.0.0/8");
		assert.equal(readFileSync(path, "utf8"), "10.0.0.0/8\n", "rename replaces wholesale");
		writeEgressAllowFile(path, "");
		assert.equal(readFileSync(path, "utf8"), "", "empty value publishes an empty file");
		assert.deepEqual(readdirSync(join(dir, "sub")), ["allow.txt"], "temp files are renamed, not left behind");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});


test("LAN-GUI resolveLanAllowSave: blank preserves absent, clearing after a save still clears", () => {
	assert.equal(resolveLanAllowSave("", undefined), undefined, "never-saved + blank stays absent (env default stands)");
	assert.equal(resolveLanAllowSave("  ", undefined), undefined);
	assert.equal(resolveLanAllowSave(" 10.0.0.0/8 ", undefined), "10.0.0.0/8");
	assert.equal(resolveLanAllowSave("", "10.0.0.0/8"), "", "saved ranges then blank clears to saved-empty");
	assert.equal(resolveLanAllowSave(undefined, "10.0.0.0/8"), "10.0.0.0/8", "absent frame field keeps the saved value");
	assert.equal(resolveLanAllowSave(42, "10.0.0.0/8"), "10.0.0.0/8", "non-string keeps the saved value");
	assert.equal(resolveLanAllowSave(undefined, undefined), undefined);
});

test("LAN-GUI allow file snapshot/restore: compensation for a failed settings save", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-lan-snap-"));
	try {
		const path = join(dir, "allow.txt");
		assert.deepEqual(snapshotEgressAllowFile(path), { content: null }, "absent file snapshots as null");
		writeEgressAllowFile(path, "10.0.0.0/8");
		const snap = snapshotEgressAllowFile(path);
		assert.deepEqual(snap, { content: "10.0.0.0/8\n" });
		writeEgressAllowFile(path, "192.168.0.0/16");
		restoreEgressAllowFile(path, snap);
		assert.equal(readFileSync(path, "utf8"), "10.0.0.0/8\n", "restore brings back the pre-save content");
		restoreEgressAllowFile(path, { content: null });
		assert.equal(existsSync(path), false, "restoring an absent snapshot removes the file");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("LAN-GUI wiring: protocol, handler, boot sync, GUI field and compose volume are connected", () => {
	const read = (p: string) => readFileSync(join(root, p), "utf8");
	assert.ok(read("shared/protocol.ts").includes("lanAllowCidrs?: string"), "settings.set carries the field");
	assert.ok(read("src/ws/handlers-settings.ts").includes("writeEgressAllowFile(allowPath, lanAllowCidrs ?? \"\")"), "handler publishes the allow file");
	assert.ok(read("src/ws/handlers-settings.ts").includes("restoreEgressAllowFile(allowRestore.path, allowRestore.snapshot)"), "handler compensates a failed save");
	assert.ok(read("src/ws/handlers-settings.ts").includes("resolveLanAllowSave(msg.lanAllowCidrs, ctx.settings.lanAllowCidrs)"), "handler preserves absent until first LAN save");
	assert.ok(read("src/agent/harness.ts").includes("LAN-GUI boot sync"), "boot sync republishes saved ranges");
	assert.ok(read("public/index.html").includes('id="lanallow"'), "General settings field exists");
	assert.ok(read("public/app.js").includes("lanAllowCidrs: lanAllowInput.value.trim()"), "GUI save sends the field");
	assert.ok(read("public/app.js").includes('msg.settings.lanAllowCidrs ?? ""'), "GUI apply fills the field");
	assert.ok(read("egress/server.ts").includes("startAllowFilePoll"), "egress polls the file");
	const compose = read("compose.yaml");
	assert.equal(compose.split("EGRESS_ALLOW_FILE: /run/egress-allow/allow.txt").length - 1, 2, "app and egress both name the file");
	assert.ok(compose.includes('"egress-allow:/run/egress-allow:ro"'), "egress mounts read-only");
	assert.equal(egressAllowFilePath() !== undefined, Boolean(process.env.EGRESS_ALLOW_FILE?.trim()), "env path gate matches");
	const appBlock = compose.slice(compose.indexOf("\n  app:\n"), compose.indexOf("\n  runner:\n"));
	assert.ok(appBlock.length > 0 && appBlock.includes('"egress-allow:/run/egress-allow"'), "app service block mounts the volume read-write");
	assert.ok(appBlock.includes("EGRESS_ALLOW_FILE: /run/egress-allow/allow.txt"), "app service block names the allow file");
	const egressBlock = compose.slice(compose.indexOf("\n  egress:\n"), compose.indexOf("\n  turn:\n"));
	assert.ok(egressBlock.length > 0 && egressBlock.includes('"egress-allow:/run/egress-allow:ro"'), "egress service block mounts the volume read-only");
	assert.ok(egressBlock.includes("EGRESS_ALLOW_FILE: /run/egress-allow/allow.txt"), "egress service block names the allow file");
});
