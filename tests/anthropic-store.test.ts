// Provider keys in the encrypted store (LayeredCredentialStore): providers are store-only (no
// credentials.json fallback), a legacy plaintext key is moved by startup migration, Docker secret-file
// keys are imported once at startup absent-only, and provider plaintext is purged from credentials.json.
// The master key is mandatory at startup (openSecretStore throws without a valid one).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { FileCredentialStore, LayeredCredentialStore, anthropicStatus, clearAnthropicKey, providerStatus, setAnthropicKey } from "../src/secrets/credentials.ts";
import { ANTHROPIC_SECRET_NAME, META_SECRET_NAME, OPENAI_SECRET_NAME, SecretStore, openSecretStore, secretsFile } from "../src/secrets/secret-store.ts";

const KEY = "sk-ant-test-browser-key-0000";
const OLD = "sk-ant-test-legacy-key-2222";

function fresh(legacy?: string) {
	const dir = mkdtempSync(join(tmpdir(), "pdw-anth-"));
	const credPath = join(dir, "credentials.json");
	if (legacy) writeFileSync(credPath, JSON.stringify({ anthropic: { type: "api_key", key: legacy } }), { mode: 0o600 });
	const file = new FileCredentialStore(credPath);
	const secrets = new SecretStore(dir, randomBytes(32));
	const credentials = new LayeredCredentialStore(file, secrets);
	const models = createModels({ credentials });
	models.setProvider(anthropicProvider());
	return { dir, credPath, credentials, models, secrets };
}

test("a legacy plaintext key is not read from the file; startup migration moves it into the store", async () => {
	const t = fresh(OLD);
	// Store-only: before migration the plaintext file entry is invisible to the layered store.
	assert.equal(await t.credentials.read("anthropic"), undefined);
	assert.equal(t.secrets.has(ANTHROPIC_SECRET_NAME), false);
	assert.deepEqual(await anthropicStatus(t.credentials, false), { source: "none" });
	assert.equal(await t.credentials.migrate(), true, "a legacy key is moved");
	assert.deepEqual(await t.credentials.read("anthropic"), { type: "api_key", key: OLD });
	assert.equal(t.secrets.read(ANTHROPIC_SECRET_NAME), OLD, "the store holds the key");
	assert.equal(existsSync(t.credPath), false, "credentials.json is deleted once its only entry migrated");
	assert.deepEqual(await anthropicStatus(t.credentials, false), { source: "browser", hint: "…2222" });
});

test("saving a key puts it in the store and leaves no plaintext copy", async () => {
	const t = fresh(OLD);
	await t.credentials.migrate(); // the startup path a real boot takes before any save
	await setAnthropicKey(t.models, KEY);
	assert.equal(t.secrets.read(ANTHROPIC_SECRET_NAME), KEY);
	assert.equal(existsSync(t.credPath) && readFileSync(t.credPath, "utf8").includes(KEY), false, "no plaintext copy in credentials.json");
	assert.equal(readFileSync(secretsFile(t.dir), "utf8").includes(KEY), false, "store file must not hold plaintext");
	assert.deepEqual(await t.credentials.read("anthropic"), { type: "api_key", key: KEY });
	assert.deepEqual(await t.credentials.list(), [{ providerId: "anthropic", type: "api_key" }]);
	assert.deepEqual(await anthropicStatus(t.credentials, true), { source: "browser", hint: "…0000" });
});

test("clearing the key removes it from the store and falls back to the Docker secret", async () => {
	const t = fresh();
	await setAnthropicKey(t.models, KEY);
	await clearAnthropicKey(t.models);
	assert.equal(t.secrets.has(ANTHROPIC_SECRET_NAME), false);
	assert.equal(await t.credentials.read("anthropic"), undefined);
	assert.deepEqual(await anthropicStatus(t.credentials, true), { source: "secret" });
	assert.deepEqual(await anthropicStatus(t.credentials, false), { source: "none" });
});

test("providers are store-only, while non-provider credentials still use the file store", async () => {
	const { credPath, credentials, secrets } = fresh();
	await credentials.modify("voice-whisper", async () => ({ type: "api_key", key: "non-provider-fake-key" }));
	assert.equal(JSON.parse(readFileSync(credPath, "utf8"))["voice-whisper"].key, "non-provider-fake-key");
	assert.deepEqual(await credentials.read("voice-whisper"), { type: "api_key", key: "non-provider-fake-key" });
	await credentials.modify("anthropic", async () => ({ type: "api_key", key: KEY }));
	assert.equal(secrets.read(ANTHROPIC_SECRET_NAME), KEY);
	assert.equal(readFileSync(credPath, "utf8").includes(KEY), false, "a provider key never lands in credentials.json");
	assert.deepEqual((await credentials.list()).map((x) => x.providerId).sort(), ["anthropic", "voice-whisper"]);
	await credentials.delete("voice-whisper");
	assert.equal(await credentials.read("voice-whisper"), undefined);
});

test("other providers use the store under their own name", async () => {
	const { credPath, credentials, secrets } = fresh();
	await credentials.modify("openai", async () => ({ type: "api_key", key: "other" }));
	assert.equal(secrets.read("openai_api_key"), "other");
	assert.equal(secrets.has(ANTHROPIC_SECRET_NAME), false);
	assert.deepEqual(await credentials.read("openai"), { type: "api_key", key: "other" });
	// No plaintext copy in credentials.json (file may not exist at all).
	assert.equal(existsSync(credPath) && readFileSync(credPath, "utf8").includes("other"), false);
});

test("openSecretStore fails closed when the master key file is missing, empty or not 64 hex", () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-open-"));
	const missing = join(dir, "nope");
	assert.throws(() => openSecretStore(dir, missing), /master key/i);
	assert.throws(() => openSecretStore(dir, missing), new RegExp(missing.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
	const keyFile = join(dir, "master_key");
	writeFileSync(keyFile, "\n");
	assert.throws(() => openSecretStore(dir, keyFile), /master key/i);
	writeFileSync(keyFile, "not-hex\n");
	assert.throws(() => openSecretStore(dir, keyFile), /master key/i);
	writeFileSync(keyFile, randomBytes(32).toString("hex") + "\n");
	assert.ok(openSecretStore(dir, keyFile) instanceof SecretStore);
});

test("startup migration moves a plaintext key into the store and is a no-op after", async () => {
	const t = fresh(OLD);
	assert.equal(await t.credentials.migrate(), true, "a legacy key is moved");
	assert.equal(existsSync(t.credPath), false, "no plaintext copy is left (file deleted)");
	assert.equal(t.secrets.read(ANTHROPIC_SECRET_NAME), OLD, "the store holds the key");
	assert.equal((await t.credentials.read("anthropic"))?.type, "api_key");
	assert.equal(await t.credentials.migrate(), false, "second run does nothing");
});

test("startup migration does nothing without a legacy key; without a master key startup fails closed", async () => {
	const none = fresh();
	assert.equal(await none.credentials.migrate(), false);
	// No store-without-a-key path at startup any more: openSecretStore throws instead of returning undefined.
	assert.throws(() => openSecretStore(none.dir, join(none.dir, "nope")), /master key/i);
});

test("startup imports secret-file keys absent-only (legacy wins), purges plaintext, and is idempotent", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-import-"));
	const credPath = join(dir, "credentials.json");
	writeFileSync(credPath, JSON.stringify({ anthropic: { type: "api_key", key: OLD } }), { mode: 0o600 });
	const secrets = new SecretStore(dir, randomBytes(32));
	const credentials = new LayeredCredentialStore(new FileCredentialStore(credPath), secrets);
	const secretFiles = {
		anthropic: "sk-ant-test-docker-file-3333",
		openai: "sk-openai-test-docker-file-4444",
		meta: "meta-test-docker-file-5555",
	};

	// The startup path: migrate the legacy plaintext first, then import the secret files.
	assert.equal(await credentials.migrate(), true);
	const imported = await credentials.importSecretFileKeys(secretFiles);
	assert.deepEqual(imported.sort(), ["meta", "openai"], "anthropic already migrated, so its secret file is not imported");
	assert.equal(secrets.read(ANTHROPIC_SECRET_NAME), OLD, "the migrated legacy key wins over the secret file");
	assert.equal(secrets.read(OPENAI_SECRET_NAME), secretFiles.openai);
	assert.equal(secrets.read(META_SECRET_NAME), secretFiles.meta);
	assert.equal(existsSync(credPath), false, "credentials.json is gone once its only entry moved");
	// An imported/migrated key reads as a stored ("browser") key, even with no secret-file fallback flag.
	assert.deepEqual(await anthropicStatus(credentials, false), { source: "browser", hint: "…2222" });
	assert.deepEqual(await providerStatus(credentials, "openai", false), { source: "browser", hint: "…4444" });
	assert.deepEqual(await credentials.read("meta"), { type: "api_key", key: secretFiles.meta });

	// Second run over the same store (fresh file store, as a restart would build): nothing changes.
	const storeBytesBefore = readFileSync(secretsFile(dir), "utf8");
	const again = new LayeredCredentialStore(new FileCredentialStore(credPath), secrets);
	assert.equal(await again.migrate(), false);
	assert.deepEqual(await again.importSecretFileKeys(secretFiles), []);
	assert.equal(secrets.read(ANTHROPIC_SECRET_NAME), OLD);
	assert.equal(secrets.read(OPENAI_SECRET_NAME), secretFiles.openai);
	assert.equal(secrets.read(META_SECRET_NAME), secretFiles.meta);
	assert.equal(readFileSync(secretsFile(dir), "utf8"), storeBytesBefore, "the store file is untouched on the second run");
	assert.equal(existsSync(credPath), false, "credentials.json stays gone");
});

// Card 2A: migrate()/importSecretFileKeys() leave .bak-phase3 copies of credentials.json and the
// secrets store file with their pre-rewrite bytes, and a later rewriting run never overwrites them.
// (The secret values below are the file's existing dummy keys; the backup bytes are compared as whole
// files so a leak/print would show in test output only, never in app logs.)
test("migrate and import leave .bak-phase3 backups of both files and never overwrite them", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bak-"));
	const credPath = join(dir, "credentials.json");
	writeFileSync(credPath, JSON.stringify({ anthropic: { type: "api_key", key: OLD } }), { mode: 0o600 });
	const secrets = new SecretStore(dir, randomBytes(32));
	secrets.set(META_SECRET_NAME, "meta-test-preexisting-8888"); // so secrets.json exists before the rewrite
	const credentials = new LayeredCredentialStore(new FileCredentialStore(credPath), secrets);
	const credBytesBefore = readFileSync(credPath, "utf8");
	const secretsBytesBefore = readFileSync(secretsFile(dir), "utf8");

	assert.equal(await credentials.migrate(), true, "the legacy key moves into the store");
	assert.equal(readFileSync(credPath + ".bak-phase3", "utf8"), credBytesBefore, "credentials.json.bak-phase3 holds the pre-migration bytes");
	assert.equal(readFileSync(secretsFile(dir) + ".bak-phase3", "utf8"), secretsBytesBefore, "secrets.json.bak-phase3 holds the pre-import bytes");

	// Recreate a purgeable credentials.json and import another provider: both files are rewritten
	// again, but the .bak-phase3 backups from the first run must be untouched.
	writeFileSync(credPath, JSON.stringify({ anthropic: { type: "api_key", key: "sk-ant-test-second-9999" } }), { mode: 0o600 });
	assert.deepEqual(await credentials.importSecretFileKeys({ openai: "sk-openai-test-docker-file-4444" }), ["openai"]);
	assert.equal(readFileSync(credPath + ".bak-phase3", "utf8"), credBytesBefore, "second import does not overwrite credentials.json.bak-phase3");
	assert.equal(readFileSync(secretsFile(dir) + ".bak-phase3", "utf8"), secretsBytesBefore, "second import does not overwrite secrets.json.bak-phase3");
});

test("a migrate with nothing to move or purge creates no .bak-phase3 files", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-bak-none-"));
	const credPath = join(dir, "credentials.json");
	writeFileSync(credPath, JSON.stringify({ "voice-whisper": { type: "api_key", key: "non-provider-fake-6666" } }), { mode: 0o600 });
	const secrets = new SecretStore(dir, randomBytes(32));
	secrets.set(ANTHROPIC_SECRET_NAME, KEY);
	const credentials = new LayeredCredentialStore(new FileCredentialStore(credPath), secrets);

	assert.equal(await credentials.migrate(), false);
	assert.deepEqual(await credentials.importSecretFileKeys({ anthropic: "sk-ant-test-docker-file-7777" }), []);
	assert.equal(existsSync(credPath + ".bak-phase3"), false, "no rewrite happened, so no credentials backup");
	assert.equal(existsSync(secretsFile(dir) + ".bak-phase3"), false, "no rewrite happened, so no secrets backup");
});

test("import never overwrites a stored key, and the purge keeps non-provider entries", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pdw-import2-"));
	const credPath = join(dir, "credentials.json");
	writeFileSync(credPath, JSON.stringify({
		anthropic: { type: "api_key", key: OLD },
		"voice-whisper": { type: "api_key", key: "non-provider-fake-6666" },
	}), { mode: 0o600 });
	const secrets = new SecretStore(dir, randomBytes(32));
	secrets.set(ANTHROPIC_SECRET_NAME, KEY); // a previously stored browser key
	const credentials = new LayeredCredentialStore(new FileCredentialStore(credPath), secrets);

	assert.deepEqual(await credentials.read("anthropic"), { type: "api_key", key: KEY }, "the stored key wins over the plaintext copy");
	assert.equal(await credentials.migrate(), false, "nothing migrated: the store already has the key");
	assert.deepEqual(await credentials.importSecretFileKeys({ anthropic: "sk-ant-test-docker-file-7777" }), [], "secret file does not overwrite");
	assert.equal(secrets.read(ANTHROPIC_SECRET_NAME), KEY);
	const remaining = JSON.parse(readFileSync(credPath, "utf8"));
	assert.equal(remaining.anthropic, undefined, "provider plaintext is purged");
	assert.equal(remaining["voice-whisper"].key, "non-provider-fake-6666", "non-provider entries survive the purge");
	assert.equal(readFileSync(credPath, "utf8").includes(OLD), false);
});
