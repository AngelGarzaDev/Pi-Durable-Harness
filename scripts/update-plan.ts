#!/usr/bin/env node
// AU3 CLI around src/update-plan.ts (pure planner). Used by scripts/update.sh.
//
//   tsx scripts/update-plan.ts --plan <candidate.json> <current.json|->
//   tsx scripts/update-plan.ts --rollback <previous.json|-> <candidate.json>
//   tsx scripts/update-plan.ts --normalize <manifest.json>
//
// Plan settings come from the environment: PDW_UPDATE_MODE (auto|notify|off,
// default auto), PDW_UPDATE_CHANNEL (stable|main, default stable),
// PDW_ALLOW_MAJOR (1), PDW_REQUIRE_SIGNATURES (0 waives; default required),
// PDW_FREE_BYTES, PDW_REQUIRED_BYTES.
//
// Exit codes: 0 = plan printed (apply / already-current / rollback /
// normalised), 3 = plan is a refusal, 1 = usage or IO error.

import { readFileSync } from "node:fs";
import {
  normalizeRelease,
  planRollback,
  planUpdate,
  type ReleaseState,
  type UpdateChannel,
  type UpdateManifest,
  type UpdateMode,
} from "../src/update-plan.js";

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

function envInt(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function fail(message: string): never {
  process.stderr.write(`update-plan: ${message}\n`);
  process.exit(1);
}

const args = process.argv.slice(2);
const mode = args[0];

try {
  if (mode === "--normalize") {
    if (!args[1]) fail("usage: --normalize <manifest.json>");
    const release = normalizeRelease(
      readJson(args[1]) as UpdateManifest,
      process.env.PDW_UPDATE_CHANNEL || "stable",
    );
    print(release);
    process.exit(0);
  }

  if (mode === "--rollback") {
    if (!args[1] || !args[2]) fail("usage: --rollback <previous.json|-> <candidate.json>");
    const previous =
      args[1] === "-" ? null : (readJson(args[1]) as ReleaseState);
    const plan = planRollback(previous, readJson(args[2]) as UpdateManifest);
    print(plan);
    process.exit(plan.action === "rollback" ? 0 : 3);
  }

  if (mode === "--plan") {
    if (!args[1] || !args[2]) fail("usage: --plan <candidate.json> <current.json|->");
    const candidate = readJson(args[1]) as UpdateManifest;
    const current =
      args[2] === "-" ? null : (readJson(args[2]) as ReleaseState);
    const plan = planUpdate({
      mode: (process.env.PDW_UPDATE_MODE || "auto") as UpdateMode,
      channel: (process.env.PDW_UPDATE_CHANNEL || "stable") as UpdateChannel,
      candidate,
      current,
      allowMajor: process.env.PDW_ALLOW_MAJOR === "1",
      requireSignatures: process.env.PDW_REQUIRE_SIGNATURES !== "0",
      freeBytes: envInt("PDW_FREE_BYTES"),
      requiredBytes: envInt("PDW_REQUIRED_BYTES"),
    });
    print(plan);
    process.exit(plan.action === "refuse" ? 3 : 0);
  }

  fail("usage: update-plan.ts (--plan|--rollback|--normalize) ...");
} catch (err) {
  fail(err instanceof Error ? err.message : String(err));
}
