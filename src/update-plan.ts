// AU3 (docs/AUTO-UPDATE.md): pure update planner for the host updater.
// No IO, no Docker, no network: manifest + current state in, decision out.
// scripts/update.sh does the side effects; this file decides whether they
// are allowed to happen. Fail-closed: anything malformed refuses.

export const UPDATE_SERVICES = ["app", "runner", "browser", "portal", "egress"] as const;
export type UpdateService = (typeof UPDATE_SERVICES)[number];
export type UpdateMode = "off" | "notify" | "auto";
export type UpdateChannel = "stable" | "main";

export const DEFAULT_IMAGE_REPOSITORIES: Record<UpdateService, string> = {
  app: "ghcr.io/angelgarzadev/pi-durable-harness/app",
  runner: "ghcr.io/angelgarzadev/pi-durable-harness/runner",
  browser: "ghcr.io/angelgarzadev/pi-durable-harness/browser",
  portal: "ghcr.io/angelgarzadev/pi-durable-harness/portal",
  egress: "ghcr.io/angelgarzadev/pi-durable-harness/egress",
};

const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;

export interface UpdateImageRef {
  repository?: unknown;
  digest?: unknown;
}

/** Release manifest as published alongside the images (AU2/AU3 contract). */
export interface UpdateManifest {
  version?: unknown;
  channel?: unknown;
  gitSha?: unknown;
  dataVersion?: unknown;
  minFromVersion?: unknown;
  signaturesVerified?: unknown;
  manualActionRequired?: unknown;
  releaseUrl?: unknown;
  requiredBytes?: unknown;
  images?: Partial<Record<UpdateService, UpdateImageRef | string>>;
}

/** Normalised release record the host stores as current.json / previous.json. */
export interface ReleaseState {
  version: string;
  channel: string;
  gitSha: string | null;
  dataVersion: number;
  images: Record<UpdateService, { repository: string; digest: string }>;
}

export interface DataMigration {
  from: number;
  to: number;
  /** Candidate writes a newer data version: rollback must restore the backup. */
  restoreBackupOnRollback: boolean;
}

export type UpdatePlan =
  | {
      action: "apply";
      reasons: string[];
      fromVersion: string | null;
      toVersion: string;
      channel: string;
      dataMigration: DataMigration;
      restoreBackupOnRollback: boolean;
      digestSet: Record<UpdateService, string>;
    }
  | {
      action: "already-current";
      reasons: string[];
      fromVersion: string;
      toVersion: string;
      channel: string;
      dataMigration: DataMigration;
      restoreBackupOnRollback: false;
      digestSet: Record<UpdateService, string>;
    }
  | {
      action: "refuse";
      reasons: string[];
      fromVersion: string | null;
      toVersion: string | null;
      channel: string | null;
      dataMigration: DataMigration | null;
      restoreBackupOnRollback: boolean;
      digestSet: Record<UpdateService, string> | null;
    };

export interface UpdatePlanInput {
  mode: UpdateMode;
  channel: UpdateChannel;
  candidate: UpdateManifest;
  /** Null means nothing installed yet (bootstrap / first install). */
  current: ReleaseState | null;
  /** Crossing a major version needs an explicit opt-in (default false). */
  allowMajor?: boolean;
  /** Signature verification is required unless explicitly waived (D5). */
  requireSignatures?: boolean;
  /** Free bytes on the host volume; checked only when provided. */
  freeBytes?: number;
  /** Extra required free bytes beyond any manifest-declared amount. */
  requiredBytes?: number;
}

export function parseSemver(value: unknown): [number, number, number] | null {
  if (typeof value !== "string") return null;
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(value.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(
  a: [number, number, number],
  b: [number, number, number],
): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

export function isValidDigest(value: unknown): value is string {
  return typeof value === "string" && DIGEST_RE.test(value);
}

function entryDigest(entry: UpdateImageRef | string | undefined): unknown {
  if (typeof entry === "string") return entry;
  return entry?.digest;
}

function entryRepository(
  entry: UpdateImageRef | string | undefined,
  service: UpdateService,
): unknown {
  if (typeof entry === "string") return DEFAULT_IMAGE_REPOSITORIES[service];
  return entry?.repository ?? DEFAULT_IMAGE_REPOSITORIES[service];
}

function validNonNegativeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null;
}

/** Normalise a manifest into the stored release record. Throws on bad digests.
 * Fail-closed (live-test finding): a missing/blank version or a present-but-
 * invalid dataVersion throws instead of being laundered into "unknown"/0,
 * which would silently disable every later version/data comparison. */
export function normalizeRelease(
  manifest: UpdateManifest,
  fallbackChannel = "stable",
): ReleaseState {
  if (
    typeof manifest.version !== "string" ||
    manifest.version.trim() === "" ||
    /\s/.test(manifest.version.trim())
  ) {
    throw new Error("missing-or-invalid-version");
  }
  if (manifest.dataVersion !== undefined && validNonNegativeInt(manifest.dataVersion) === null) {
    throw new Error("invalid-data-version");
  }
  const images = {} as ReleaseState["images"];
  for (const svc of UPDATE_SERVICES) {
    const entry = manifest.images?.[svc];
    const digest = entryDigest(entry);
    const repository = entryRepository(entry, svc);
    if (!isValidDigest(digest)) {
      throw new Error(`missing-or-invalid-digest:${svc}`);
    }
    if (typeof repository !== "string" || repository.trim() === "") {
      throw new Error(`missing-or-invalid-repository:${svc}`);
    }
    images[svc] = { repository, digest };
  }
  const dataVersion = validNonNegativeInt(manifest.dataVersion) ?? 0;
  return {
    version: manifest.version.trim(),
    channel:
      typeof manifest.channel === "string" && manifest.channel.trim() !== ""
        ? manifest.channel
        : fallbackChannel,
    gitSha: typeof manifest.gitSha === "string" ? manifest.gitSha : null,
    dataVersion,
    images,
  };
}

export function planUpdate(input: UpdatePlanInput): UpdatePlan {
  const reasons: string[] = [];
  const candidate = input.candidate;
  const current = input.current;
  const toVersion =
    typeof candidate.version === "string" && candidate.version.trim() !== ""
      ? candidate.version
      : null;
  if (toVersion === null) reasons.push("invalid-version");
  // Stable releases are semver by contract (AU2 stamps X.Y.Z on tags). A
  // non-semver stable candidate would bypass downgrade/major/minFrom checks
  // below, so refuse it outright; preview builds use the main channel.
  if (input.channel === "stable" && toVersion !== null && !parseSemver(toVersion)) {
    reasons.push("invalid-stable-version");
  }
  // A present-but-unparseable minFromVersion must not be silently ignored.
  if (candidate.minFromVersion !== undefined && !parseSemver(candidate.minFromVersion)) {
    reasons.push("invalid-min-from-version");
  }

  const candidateChannel =
    typeof candidate.channel === "string" ? candidate.channel : null;
  if (candidateChannel === null) {
    reasons.push("invalid-channel");
  } else if (candidateChannel !== input.channel) {
    reasons.push(`channel-mismatch:${candidateChannel}!=${input.channel}`);
  }

  // Every service must carry a well-formed digest; the set is atomic (D6).
  const digestSet = {} as Record<UpdateService, string>;
  let digestSetValid = true;
  for (const svc of UPDATE_SERVICES) {
    const entry = candidate.images?.[svc];
    const digest = entryDigest(entry);
    const repository = entryRepository(entry, svc);
    if (!isValidDigest(digest)) {
      reasons.push(`missing-or-invalid-digest:${svc}`);
      digestSetValid = false;
    } else {
      digestSet[svc] = digest;
    }
    if (typeof repository !== "string" || repository.trim() === "") {
      reasons.push(`missing-or-invalid-repository:${svc}`);
      digestSetValid = false;
    }
  }

  // Only an explicit auto mode may apply; off/notify never touch the stack.
  if (input.mode !== "auto") {
    reasons.push(`update-mode-${input.mode}-does-not-apply`);
  }

  if (input.requireSignatures !== false && candidate.signaturesVerified !== true) {
    reasons.push("signatures-not-verified");
  }

  if (candidate.manualActionRequired) {
    reasons.push(
      typeof candidate.manualActionRequired === "string"
        ? `manual-action-required:${candidate.manualActionRequired}`
        : "manual-action-required",
    );
  }

  const candidateDataVersion =
    candidate.dataVersion === undefined
      ? 0
      : validNonNegativeInt(candidate.dataVersion);
  if (candidateDataVersion === null) reasons.push("invalid-data-version");

  const manifestRequired =
    candidate.requiredBytes === undefined
      ? 0
      : validNonNegativeInt(candidate.requiredBytes);
  if (manifestRequired === null) reasons.push("invalid-required-bytes");
  const requiredBytes = Math.max(manifestRequired ?? 0, input.requiredBytes ?? 0);
  if (input.freeBytes !== undefined) {
    if (
      typeof input.freeBytes !== "number" ||
      !Number.isFinite(input.freeBytes) ||
      input.freeBytes < 0
    ) {
      reasons.push("invalid-free-bytes");
    } else if (requiredBytes > 0 && input.freeBytes < requiredBytes) {
      reasons.push("insufficient-free-space");
    }
  }

  const baseMigration: DataMigration = {
    from: current?.dataVersion ?? 0,
    to: candidateDataVersion ?? 0,
    restoreBackupOnRollback:
      candidateDataVersion !== null && candidateDataVersion > (current?.dataVersion ?? 0),
  };

  const refuse = (extra: string[]): UpdatePlan => ({
    action: "refuse",
    reasons: [...reasons, ...extra],
    fromVersion: current?.version ?? null,
    toVersion,
    channel: candidateChannel,
    dataMigration: candidateDataVersion !== null ? baseMigration : null,
    restoreBackupOnRollback: baseMigration.restoreBackupOnRollback,
    digestSet: digestSetValid ? digestSet : null,
  });

  if (current === null) {
    if (reasons.length > 0) return refuse([]);
    return {
      action: "apply",
      reasons: [],
      fromVersion: null,
      toVersion: toVersion as string,
      channel: candidateChannel as string,
      dataMigration: { from: 0, to: baseMigration.to, restoreBackupOnRollback: false },
      restoreBackupOnRollback: false,
      digestSet,
    };
  }

  // Current state must itself be well-formed before we trust comparisons.
  let currentValid = true;
  for (const svc of UPDATE_SERVICES) {
    if (!isValidDigest(current.images?.[svc]?.digest)) {
      reasons.push(`invalid-current-digest:${svc}`);
      currentValid = false;
    }
  }
  if (!currentValid) return refuse([]);

  // Identical digest set: nothing to do, whatever the mode/labels say.
  if (
    digestSetValid &&
    UPDATE_SERVICES.every((svc) => digestSet[svc] === current.images[svc].digest)
  ) {
    return {
      action: "already-current",
      // Keep any refusal-grade reasons visible for logging; the action and
      // digest equality are what "nothing to do" keys off.
      reasons: [...reasons],
      fromVersion: current.version,
      toVersion: current.version,
      channel: current.channel,
      dataMigration: baseMigration,
      restoreBackupOnRollback: false,
      digestSet,
    };
  }

  // Version ordering only applies when both sides are real semver; preview
  // builds (main-<shortsha>) are ordered by digest change alone.
  const candidateSemver = parseSemver(toVersion);
  const currentSemver = parseSemver(current.version);
  if (candidateSemver && currentSemver) {
    if (compareSemver(candidateSemver, currentSemver) < 0) {
      reasons.push("downgrade-refused");
    }
    if (candidateSemver[0] > currentSemver[0] && input.allowMajor !== true) {
      reasons.push("major-upgrade-refused");
    }
    const minFrom = parseSemver(candidate.minFromVersion);
    if (minFrom && compareSemver(currentSemver, minFrom) < 0) {
      reasons.push("below-min-from-version");
    }
  }

  if (
    candidateDataVersion !== null &&
    candidateDataVersion < current.dataVersion
  ) {
    reasons.push("data-version-downgrade-refused");
  }

  if (reasons.length > 0) return refuse([]);

  return {
    action: "apply",
    reasons: [],
    fromVersion: current.version,
    toVersion: toVersion as string,
    channel: candidateChannel as string,
    dataMigration: baseMigration,
    restoreBackupOnRollback: baseMigration.restoreBackupOnRollback,
    digestSet,
  };
}

export interface RollbackPlan {
  action: "rollback" | "refuse";
  reasons: string[];
  fromVersion: string | null;
  toVersion: string | null;
  /** True when the failed candidate raised dataVersion: restore backup first. */
  restoreBackup: boolean;
}

/**
 * Decide a rollback after a failed health gate. `previous` is the last-good
 * release (the state current at apply time); `candidate` is what failed.
 */
export function planRollback(
  previous: ReleaseState | null,
  candidate: UpdateManifest,
): RollbackPlan {
  const fromVersion =
    typeof candidate.version === "string" ? candidate.version : null;
  if (previous === null) {
    return {
      action: "refuse",
      reasons: ["no-previous-release"],
      fromVersion,
      toVersion: null,
      restoreBackup: false,
    };
  }
  const candidateDataVersion =
    candidate.dataVersion === undefined
      ? previous.dataVersion
      : validNonNegativeInt(candidate.dataVersion);
  // Present-but-invalid dataVersion: fail towards restoring the backup
  // (the safe direction), never towards skipping the restore.
  const restoreBackup =
    candidate.dataVersion !== undefined &&
    (candidateDataVersion === null || candidateDataVersion > previous.dataVersion);
  return {
    action: "rollback",
    reasons: restoreBackup ? ["restore-backup-before-up"] : [],
    fromVersion,
    toVersion: previous.version,
    restoreBackup,
  };
}
