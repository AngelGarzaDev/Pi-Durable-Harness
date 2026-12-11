#!/usr/bin/env node
// AU2/AU3 producer (live-test fix): build the release manifest the host updater
// (scripts/update.sh) and the app's notify check (src/update-check.ts) consume.
// Before this existed, NOTHING published update-manifest.json: both channel
// default URLs 404'd forever, so scheduled auto-update and notify were dead.
//
//   node scripts/release-manifest.mjs --version <v> --channel <stable|main>
//     --git-sha <sha> --release-url <https://...>
//     --digest app=sha256:... --digest runner=sha256:...
//     --digest browser=sha256:... --digest portal=sha256:...
//     [--data-version <n>]   (default 0; bump only with a data migration)
//
// signaturesVerified is written true because the publish workflow only runs
// this after cosign-signing every digest (job `needs`); the host updater still
// re-verifies each signature itself before applying (D5). Exit 1 on any bad
// input; nothing is printed to stdout in that case.

const SERVICES = ["app", "runner", "browser", "portal", "egress"];
const REPOSITORIES = {
  app: "ghcr.io/angelgarzadev/pi-durable-harness/app",
  runner: "ghcr.io/angelgarzadev/pi-durable-harness/runner",
  browser: "ghcr.io/angelgarzadev/pi-durable-harness/browser",
  portal: "ghcr.io/angelgarzadev/pi-durable-harness/portal",
  egress: "ghcr.io/angelgarzadev/pi-durable-harness/egress",
};
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

function die(message) {
  process.stderr.write(`release-manifest: ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const opts = { digests: {} };
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const next = () => {
    if (i + 1 >= args.length) die(`missing value for ${a}`);
    return args[++i];
  };
  if (a === "--version") opts.version = next();
  else if (a === "--channel") opts.channel = next();
  else if (a === "--git-sha") opts.gitSha = next();
  else if (a === "--release-url") opts.releaseUrl = next();
  else if (a === "--data-version") opts.dataVersion = next();
  else if (a === "--digest") {
    const kv = next();
    const eq = kv.indexOf("=");
    if (eq <= 0) die(`--digest expects <service>=<digest>, got ${kv}`);
    const svc = kv.slice(0, eq);
    if (!SERVICES.includes(svc)) die(`unknown service in --digest: ${svc}`);
    if (opts.digests[svc]) die(`duplicate --digest for ${svc}`);
    opts.digests[svc] = kv.slice(eq + 1);
  } else die(`unknown argument: ${a}`);
}

if (!opts.version || /\s/.test(opts.version)) die("--version must be one whitespace-free token");
if (opts.channel !== "stable" && opts.channel !== "main") die("--channel must be stable|main");
if (opts.channel === "stable" && !/^\d+\.\d+\.\d+$/.test(opts.version)) {
  die(`stable version must be semver X.Y.Z, got ${opts.version}`);
}
if (opts.channel === "main" && !/^main-[0-9a-f]{7,40}$/.test(opts.version)) {
  die(`main version must be main-<shortsha>, got ${opts.version}`);
}
if (!opts.gitSha || !/^[0-9a-f]{7,64}$/i.test(opts.gitSha)) die("--git-sha must be a hex commit sha");
if (!opts.releaseUrl || !/^https?:\/\/\S+$/.test(opts.releaseUrl)) die("--release-url must be an http(s) URL");
let dataVersion = 0;
if (opts.dataVersion !== undefined) {
  if (!/^\d+$/.test(opts.dataVersion)) die("--data-version must be a non-negative integer");
  dataVersion = Number(opts.dataVersion);
}

const images = {};
for (const svc of SERVICES) {
  const digest = opts.digests[svc];
  if (!DIGEST_RE.test(digest ?? "")) die(`missing-or-invalid-digest:${svc}`);
  images[svc] = { repository: REPOSITORIES[svc], digest };
}

process.stdout.write(
  JSON.stringify(
    {
      version: opts.version,
      channel: opts.channel,
      gitSha: opts.gitSha.toLowerCase(),
      dataVersion,
      manualActionRequired: false,
      signaturesVerified: true,
      releaseUrl: opts.releaseUrl,
      images,
    },
    null,
    2,
  ) + "\n",
);
