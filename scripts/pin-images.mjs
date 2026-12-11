#!/usr/bin/env node
// AU3 helper: rewrite compose.registry.yaml image lines from tag refs to
// immutable digest refs taken from a release manifest, so the host updater
// always runs exactly the verified digest set (never a moving tag).
//
//   node scripts/pin-images.mjs <manifest.json> <compose.registry.yaml>
//
// Manifest images may be {repository, digest} objects or bare digest strings
// (default GHCR repository per service). Exit 1 on any missing/invalid digest
// or image line; nothing is written to stdout in that case.

import { readFileSync } from "node:fs";

const SERVICES = ["app", "runner", "browser", "portal", "egress"];
const DEFAULT_REPOSITORIES = {
  app: "ghcr.io/angelgarzadev/pi-durable-harness/app",
  runner: "ghcr.io/angelgarzadev/pi-durable-harness/runner",
  browser: "ghcr.io/angelgarzadev/pi-durable-harness/browser",
  portal: "ghcr.io/angelgarzadev/pi-durable-harness/portal",
  egress: "ghcr.io/angelgarzadev/pi-durable-harness/egress",
};
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

function die(message) {
  process.stderr.write(`pin-images: ${message}\n`);
  process.exit(1);
}

const [manifestPath, composePath] = process.argv.slice(2);
if (!manifestPath || !composePath) {
  die("usage: pin-images.mjs <manifest.json> <compose.registry.yaml>");
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
} catch (err) {
  die(`cannot read manifest ${manifestPath}: ${err.message}`);
}

let out;
try {
  out = readFileSync(composePath, "utf8");
} catch (err) {
  die(`cannot read compose file ${composePath}: ${err.message}`);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

for (const svc of SERVICES) {
  const entry = manifest.images?.[svc];
  const digest = typeof entry === "string" ? entry : entry?.digest;
  const repository =
    (typeof entry !== "string" && entry?.repository) || DEFAULT_REPOSITORIES[svc];
  if (!DIGEST_RE.test(digest ?? "")) {
    die(`missing-or-invalid-digest:${svc}`);
  }
  const re = new RegExp(
    `^([ \\t]*image:[ \\t]*)${escapeRegExp(repository)}:[^\\s#]+[ \\t]*$`,
    "m",
  );
  if (!re.test(out)) {
    die(`no image line for ${svc} (${repository}) in ${composePath}`);
  }
  out = out.replace(re, `$1${repository}@${digest}`);
}

process.stdout.write(out);
