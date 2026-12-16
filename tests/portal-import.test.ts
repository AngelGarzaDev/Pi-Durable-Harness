// One-time legacy import (PortalStore.importLegacy): the old portal container's key + host pins move
// into the local store from stateDir/hosts.json + legacyDir/hosts.yaml. All fixtures are generated in
// fresh temp dirs; the secret store is a Map-backed stub and the key is a dummy PEM (no real secrets).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PortalStore, SSH_PRIVATE_KEY_SECRET, SSH_PUBLIC_KEY_SECRET } from "../src/secrets/portal.ts";
import { fingerprintSha256, renderHostsYaml } from "../src/secrets/portal-keys.ts";
import type { SecretStore } from "../src/secrets/secret-store.ts";

const PEM = "-----BEGIN OPENSSH PRIVATE KEY-----\nfake\n-----END OPENSSH PRIVATE KEY-----\n";
const PUB = "ssh-ed25519 AAAAfake comment";
const body = (n: number) => Buffer.alloc(32, n).toString("base64");
const fp = (keyBody: string) => fingerprintSha256(`ssh-ed25519 ${keyBody}`);

function makeStore(dataDir: string) {
	const values = new Map<string, string>();
	const secretStore = {
		read: (name: string) => values.get(name),
		set: (name: string, value: string) => {
			if (/[\u0000-\u001f\u007f]/.test(value)) throw new Error("The value must not contain control characters or line breaks.");
			values.set(name, value);
		},
	} as unknown as SecretStore;
	return { store: new PortalStore(dataDir, secretStore), values };
}

/** The full upgrade fixture: a seeded local host, 2 state hosts, 1 new legacy host + 1 collision. */
function buildFullFixture() {
	const root = mkdtempSync(join(tmpdir(), "pdw-portal-import-"));
	const dataDir = join(root, "data");
	const stateDir = join(root, "state");
	const legacyDir = join(root, "legacy");
	mkdirSync(join(dataDir, "ssh"), { recursive: true });
	mkdirSync(stateDir, { recursive: true });
	mkdirSync(legacyDir, { recursive: true });
	const { store, values } = makeStore(dataDir);

	const bodies = { local: body(1), alpha: body(2), beta: body(3), gamma: body(4), sharedLegacy: body(5) };

	// Local seeded host that one legacy entry collides with.
	writeFileSync(
		join(dataDir, "ssh", "hosts.json"),
		JSON.stringify({
			version: 1,
			hosts: [{
				name: "shared",
				host: "local.example",
				port: 22,
				user: "localuser",
				strictHostKeyChecking: true,
				fingerprint: fp(bodies.local),
				knownHostsLine: `local.example ssh-ed25519 ${bodies.local}`,
			}],
		}, null, 2),
	);

	// stateDir: hosts.json (alpha fully formed, beta fingerprint-only on a non-22 port), known_hosts, key.
	writeFileSync(join(stateDir, "hosts.json"), JSON.stringify({
		version: 1,
		hosts: [
			{ name: "alpha", host: "alpha.example", port: 22, user: "alice", fingerprint: fp(bodies.alpha), knownHostsLine: `alpha.example ssh-ed25519 ${bodies.alpha}` },
			{ name: "beta", host: "beta.example", port: 2222, user: "bob", fingerprint: fp(bodies.beta) },
		],
	}, null, 2));
	writeFileSync(join(stateDir, "known_hosts"), `alpha.example ssh-ed25519 ${bodies.alpha}\n[beta.example]:2222 ssh-ed25519 ${bodies.beta}\n`);
	writeFileSync(join(stateDir, "id_ed25519"), PEM);
	writeFileSync(join(stateDir, "id_ed25519.pub"), `${PUB}\n`);

	// legacyDir: hosts.yaml in the exact renderHostsYaml format (1 new host + the colliding one).
	writeFileSync(join(legacyDir, "hosts.yaml"), renderHostsYaml([
		{ name: "gamma", host: "gamma.example", port: 22, user: "carol", strictHostKeyChecking: true },
		{ name: "shared", host: "shared-legacy.example", port: 22, user: "dave", strictHostKeyChecking: true },
	]));
	writeFileSync(join(legacyDir, "known_hosts"), `gamma.example ssh-ed25519 ${bodies.gamma}\nshared-legacy.example ssh-ed25519 ${bodies.sharedLegacy}\n`);

	return { dataDir, stateDir, legacyDir, store, values, bodies };
}

test("importLegacy imports the key and the new hosts, skips the local collision, and writes the marker", async () => {
	const f = buildFullFixture();
	const hostsBytesBefore = readFileSync(join(f.dataDir, "ssh", "hosts.json"), "utf8");
	const summary = f.store.importLegacy(f.stateDir, f.legacyDir);
	assert.ok(summary);

	assert.equal(summary.keyImported, true);
	assert.equal(Buffer.from(f.values.get(SSH_PRIVATE_KEY_SECRET)!, "base64").toString("utf8"), PEM.trim());
	assert.equal(f.values.get(SSH_PUBLIC_KEY_SECRET), PUB);
	assert.deepEqual(summary.addedHosts, ["alpha", "beta", "gamma"]);
	assert.deepEqual(summary.skippedHosts, ["shared"]);
	assert.ok(summary.warnings.some((w) => w.includes("shared")));

	// Card 2A: the merged save is preceded by a .bak-phase3 copy of the original local hosts file.
	assert.equal(readFileSync(join(f.dataDir, "ssh", "hosts.json.bak-phase3"), "utf8"), hostsBytesBefore, "hosts.json.bak-phase3 holds the pre-import bytes");

	const local = JSON.parse(readFileSync(join(f.dataDir, "ssh", "hosts.json"), "utf8"));
	assert.deepEqual(local.hosts.map((h: { name: string }) => h.name), ["shared", "alpha", "beta", "gamma"]);
	const byName = new Map(local.hosts.map((h: { name: string }) => [h.name, h]));
	// The seeded local host is untouched by the colliding legacy entry.
	assert.equal(byName.get("shared").host, "local.example");
	assert.equal(byName.get("alpha").fingerprint, fp(f.bodies.alpha));
	assert.equal(byName.get("beta").fingerprint, fp(f.bodies.beta));
	assert.equal(byName.get("beta").knownHostsLine, `[beta.example]:2222 ssh-ed25519 ${f.bodies.beta}`);
	// The yaml host's fingerprint comes from its known_hosts pin.
	assert.equal(byName.get("gamma").fingerprint, fingerprintSha256(`ssh-ed25519 ${f.bodies.gamma}`));
	assert.equal(byName.get("gamma").knownHostsLine, `gamma.example ssh-ed25519 ${f.bodies.gamma}`);

	const markerPath = join(f.dataDir, "ssh", "imported.json");
	assert.ok(existsSync(markerPath));
	assert.equal(statSync(markerPath).mode & 0o777, 0o600);
	const marker = JSON.parse(readFileSync(markerPath, "utf8"));
	assert.equal(marker.version, 1);
	assert.deepEqual(marker.addedHosts, ["alpha", "beta", "gamma"]);
	assert.deepEqual(marker.skippedHosts, ["shared"]);
	assert.equal(marker.keyImported, true);

	const status = await f.store.status();
	assert.deepEqual(status.hosts.map((h) => h.name), ["shared", "alpha", "beta", "gamma"]);
});

test("a second importLegacy call is a no-op (marker present)", () => {
	const f = buildFullFixture();
	assert.ok(f.store.importLegacy(f.stateDir, f.legacyDir));
	const hostsBefore = readFileSync(join(f.dataDir, "ssh", "hosts.json"), "utf8");
	const markerBefore = readFileSync(join(f.dataDir, "ssh", "imported.json"), "utf8");
	const secretsBefore = [...f.values.entries()];

	assert.equal(f.store.importLegacy(f.stateDir, f.legacyDir), undefined);
	assert.equal(readFileSync(join(f.dataDir, "ssh", "hosts.json"), "utf8"), hostsBefore);
	assert.equal(readFileSync(join(f.dataDir, "ssh", "imported.json"), "utf8"), markerBefore);
	assert.deepEqual([...f.values.entries()], secretsBefore);
});

test("no source dirs: undefined and no marker", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-portal-import-"));
	const dataDir = join(root, "data");
	const { store, values } = makeStore(dataDir);
	assert.equal(store.importLegacy(join(root, "no-state"), join(root, "no-legacy")), undefined);
	assert.equal(existsSync(join(dataDir, "ssh", "imported.json")), false);
	assert.equal(existsSync(join(dataDir, "ssh", "hosts.json")), false);
	assert.equal(values.size, 0);
});

test("a hosts.json fingerprint that disagrees with known_hosts skips that host (possible key change)", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-portal-import-"));
	const dataDir = join(root, "data");
	const stateDir = join(root, "state");
	mkdirSync(stateDir, { recursive: true });
	const { store } = makeStore(dataDir);
	const goodBody = body(11);
	const badActualBody = body(12);
	const badStatedBody = body(13);
	writeFileSync(join(stateDir, "hosts.json"), JSON.stringify({
		hosts: [
			{ name: "good", host: "good.example", port: 22, user: "gooduser", fingerprint: fp(goodBody) },
			{ name: "bad", host: "bad.example", port: 22, user: "baduser", fingerprint: fp(badStatedBody) },
		],
	}));
	writeFileSync(join(stateDir, "known_hosts"), `good.example ssh-ed25519 ${goodBody}\nbad.example ssh-ed25519 ${badActualBody}\n`);

	const summary = store.importLegacy(stateDir, join(root, "no-legacy"));
	assert.ok(summary);
	assert.deepEqual(summary.addedHosts, ["good"]);
	assert.deepEqual(summary.skippedHosts, ["bad"]);
	assert.equal(summary.keyImported, false);
	assert.ok(summary.warnings.some((w) => w.includes("bad") && /does not match/.test(w)));
	assert.ok(existsSync(join(dataDir, "ssh", "imported.json")), "marker still written");

	const local = JSON.parse(readFileSync(join(dataDir, "ssh", "hosts.json"), "utf8"));
	assert.deepEqual(local.hosts.map((h: { name: string }) => h.name), ["good"]);
	assert.equal(local.hosts[0].knownHostsLine, `good.example ssh-ed25519 ${goodBody}`);
});

test("a bare-array hosts.json is tolerated and the fingerprint derives from known_hosts", () => {
	const root = mkdtempSync(join(tmpdir(), "pdw-portal-import-"));
	const dataDir = join(root, "data");
	const stateDir = join(root, "state");
	mkdirSync(stateDir, { recursive: true });
	const { store } = makeStore(dataDir);
	const bareBody = body(21);
	writeFileSync(join(stateDir, "hosts.json"), JSON.stringify([{ name: "bare", host: "bare.example", port: 22, user: "bareuser" }]));
	writeFileSync(join(stateDir, "known_hosts"), `bare.example ssh-ed25519 ${bareBody}\n`);

	const summary = store.importLegacy(stateDir, join(root, "no-legacy"));
	assert.ok(summary);
	assert.deepEqual(summary.addedHosts, ["bare"]);
	assert.deepEqual(summary.skippedHosts, []);

	const local = JSON.parse(readFileSync(join(dataDir, "ssh", "hosts.json"), "utf8"));
	assert.equal(local.hosts[0].fingerprint, fp(bareBody));
	assert.equal(local.hosts[0].knownHostsLine, `bare.example ssh-ed25519 ${bareBody}`);
});

// Card 2C (bug 10): a corrupt LOCAL ssh/hosts.json must abort the whole legacy import before any
// key import, candidate processing, saveHosts, or marker write — otherwise the pre-fix code
// degraded the unreadable local file to [] and overwrote it with only the imported hosts. Valid
// legacy SOURCE files keep their warn-and-skip behaviour (covered above); only the local file
// aborts. After the local file is fixed to valid JSON, a re-call imports merged existing+legacy.
for (const corrupt of ["{nope", JSON.stringify({ hosts: "x" })]) {
	test(`corrupt local hosts.json (${corrupt.slice(0, 12)}…) aborts the import, then a fixed file imports merged`, async () => {
		const root = mkdtempSync(join(tmpdir(), "pdw-portal-import-corrupt-"));
		const dataDir = join(root, "data");
		const stateDir = join(root, "state");
		const legacyDir = join(root, "legacy");
		mkdirSync(join(dataDir, "ssh"), { recursive: true });
		mkdirSync(stateDir, { recursive: true });
		mkdirSync(legacyDir, { recursive: true });
		const { store, values } = makeStore(dataDir);
		const localPath = join(dataDir, "ssh", "hosts.json");
		writeFileSync(localPath, corrupt);

		// Valid legacy source + key that WOULD import (alpha + the fixture PEM) if not aborted.
		const alphaBody = body(41);
		writeFileSync(join(stateDir, "hosts.json"), JSON.stringify({
			version: 1,
			hosts: [{ name: "alpha", host: "alpha.example", port: 22, user: "alice", fingerprint: fp(alphaBody), knownHostsLine: `alpha.example ssh-ed25519 ${alphaBody}` }],
		}, null, 2));
		writeFileSync(join(stateDir, "known_hosts"), `alpha.example ssh-ed25519 ${alphaBody}\n`);
		writeFileSync(join(stateDir, "id_ed25519"), PEM);
		writeFileSync(join(stateDir, "id_ed25519.pub"), `${PUB}\n`);

		const aborted = store.importLegacy(stateDir, legacyDir);
		assert.ok(aborted, "the aborted import still returns a summary");
		assert.deepEqual(aborted.addedHosts, []);
		assert.deepEqual(aborted.skippedHosts, []);
		assert.equal(aborted.keyImported, false);
		assert.ok(aborted.warnings.some((w) => w.includes("could not read the existing local SSH hosts")), `warnings name the unreadable local file: ${JSON.stringify(aborted.warnings)}`);
		assert.ok(aborted.warnings.includes("legacy import aborted: fix or remove the local SSH hosts file, then restart"), "warnings carry the abort instruction");
		assert.deepEqual(readFileSync(localPath), Buffer.from(corrupt, "utf8"), "the corrupt local file is byte-identical (never overwritten by imported-only hosts)");
		assert.equal(existsSync(join(dataDir, "ssh", "imported.json")), false, "no import marker is written, so a later restart can retry");
		assert.equal(values.size, 0, "the secret store is still empty: no SSH key was imported");
		assert.equal(values.get(SSH_PRIVATE_KEY_SECRET), undefined);

		// Fix the local file to valid JSON holding one existing host, then re-call: the import now
		// succeeds and merges existing + legacy (key imported, marker written).
		const existingBody = body(42);
		writeFileSync(localPath, JSON.stringify({
			version: 1,
			hosts: [{
				name: "existing",
				host: "local.example",
				port: 22,
				user: "localuser",
				strictHostKeyChecking: true,
				fingerprint: fp(existingBody),
				knownHostsLine: `local.example ssh-ed25519 ${existingBody}`,
			}],
		}, null, 2));

		const merged = store.importLegacy(stateDir, legacyDir);
		assert.ok(merged);
		assert.deepEqual(merged.addedHosts, ["alpha"]);
		assert.deepEqual(merged.skippedHosts, []);
		assert.equal(merged.keyImported, true);
		assert.equal(Buffer.from(values.get(SSH_PRIVATE_KEY_SECRET)!, "base64").toString("utf8"), PEM.trim());
		const local = JSON.parse(readFileSync(localPath, "utf8"));
		assert.deepEqual(local.hosts.map((h: { name: string }) => h.name), ["existing", "alpha"], "existing local host kept, legacy host merged in");
		assert.equal(local.hosts[0].host, "local.example");
		assert.equal(local.hosts[1].fingerprint, fp(alphaBody));
		assert.ok(existsSync(join(dataDir, "ssh", "imported.json")), "marker written after the successful retry");
		const status = await store.status();
		assert.deepEqual(status.hosts.map((h) => h.name), ["existing", "alpha"]);
		assert.equal(status.error, undefined);
	});
}
