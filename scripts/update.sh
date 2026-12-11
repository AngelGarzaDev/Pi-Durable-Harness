#!/usr/bin/env bash
# AU3 host updater (docs/AUTO-UPDATE.md, decisions D1-D6 adopted 2026-12-10).
# Runs ON THE DOCKER HOST, never inside the app containers (no docker.sock in
# containers; D4). Applies a published, cosign-signed digest set atomically:
# verify signatures -> pull exact digests -> quiesce -> back up app-data
# (plus portal-state when present) -> recreate all services from a digest-pinned compose ->
# health gate -> on failure roll back to the previous digest set (restoring
# the backup first when the failed candidate had raised dataVersion).
#
# Usage:
#   scripts/update.sh --manifest <manifest.json|https://...>
#                     [--dry-run] [--allow-major]
#   scripts/update.sh --init-current <installed-release.json>   (one-time bootstrap)
#
# Key env: PDW_PROJECT (default pi-durable-web), PDW_UPDATE_MODE (auto, default;
# off/notify never apply), PDW_UPDATE_CHANNEL (stable|main, default stable),
# PDW_UPDATE_STATE_DIR (default <repo>/update-state), PDW_UPDATE_BACKUP_DIR,
# PDW_COMPOSE_FILE (registry override, default compose.registry.yaml),
# PDW_BASE_COMPOSE_FILE (base stack, default compose.yaml) — applies always run
# `-f base -f pinned` together; the pinned override alone lacks volumes/secrets/
# ports/networks. PDW_HEALTH_TIMEOUT_S (180), PDW_KEEP_BACKUPS (2),
# PDW_REQUIRED_BYTES (extra free-space floor; e.g. 1 GiB),
# PDW_REQUIRE_SIGNATURES (0 waives cosign; testing only),
# PDW_COSIGN_IDENTITY_REGEXP / PDW_COSIGN_OIDC_ISSUER (keyless verification
# identity; defaults pin this repo's publish-images workflow on GitHub Actions),
# PDW_APP_DATA_DIR / PDW_PORTAL_STATE_DIR (override the named-volume mountpoint
# lookup; testing/non-standard layouts).
# Host prerequisite: this checkout with `npm ci` done (the planner runs via the
# tsx in node_modules). There is no Node-free path in v1 (docs/AUTO-UPDATE.md).
#
# Exit codes: 0 ok (applied / already-current / dry-run / bootstrapped),
# 3 refused by planner, 4 apply failed (up or health gate) and rollback
# attempted, 1 usage / IO / verification error before any change.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TSX="$ROOT/node_modules/.bin/tsx"
SERVICES=(app runner browser egress)

PROJECT="${PDW_PROJECT:-pi-durable-web}"
STATE_DIR="${PDW_UPDATE_STATE_DIR:-$ROOT/update-state}"
BACKUP_DIR="${PDW_UPDATE_BACKUP_DIR:-$STATE_DIR/backups}"
COMPOSE_FILE="${PDW_COMPOSE_FILE:-$ROOT/compose.registry.yaml}"
BASE_COMPOSE_FILE="${PDW_BASE_COMPOSE_FILE:-$ROOT/compose.yaml}"
# Keyless cosign verification (live-test finding): modern cosign REFUSES keyless
# verify without an identity, and an unpinned identity would accept any Fulcio
# cert. Defaults pin this repo's publish-images workflow (main or vX.Y.Z tag refs).
COSIGN_IDENTITY_REGEXP="${PDW_COSIGN_IDENTITY_REGEXP:-^https://github\\.com/AngelGarzaDev/Pi-Durable-Harness/\\.github/workflows/publish-images\\.yml@(refs/heads/main|refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+)$}"
COSIGN_OIDC_ISSUER="${PDW_COSIGN_OIDC_ISSUER:-https://token.actions.githubusercontent.com}"
HEALTH_TIMEOUT="${PDW_HEALTH_TIMEOUT_S:-180}"
KEEP_BACKUPS="${PDW_KEEP_BACKUPS:-2}"
ALLOW_MAJOR=0
DRY_RUN=0
MANIFEST_ARG=""
INIT_CURRENT=""

WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

log() { printf '[update] %s\n' "$*"; }
die() { printf '[update] ERROR: %s\n' "$*" >&2; exit 1; }

# compose_cmd <override-file> <compose-args...>: base stack + one override.
# The pinned registry override alone is NOT a runnable stack (no volumes,
# secrets, ports, networks, healthchecks) — always pair it with the base file.
compose_cmd() {
  local override="$1"; shift
  docker compose -p "$PROJECT" -f "$BASE_COMPOSE_FILE" -f "$override" "$@"
}

# write_atomic <src> <dest>: copy via a same-directory temp file + rename, so a
# crash mid-write can never truncate current.json/previous.json.
write_atomic() {
  local src="$1" dest="$2"
  local tmp="${dest}.tmp.$$"
  cp "$src" "$tmp" && mv "$tmp" "$dest"
}

usage() {
  printf '%s\n' \
    "usage: update.sh --manifest <manifest.json|URL> [--dry-run] [--allow-major]" \
    "       update.sh --init-current <installed-release.json>" >&2
  exit 1
}

# json_get <file> <top-level-field>: prints scalar value or empty.
json_get() {
  JSON_FILE="$1" JSON_FIELD="$2" node --input-type=commonjs -e '
    const fs = require("fs");
    const o = JSON.parse(fs.readFileSync(process.env.JSON_FILE, "utf8"));
    const v = o[process.env.JSON_FIELD];
    process.stdout.write(v === undefined || v === null ? "" : String(v));
  '
}

# json_image <file> <service> <repository|digest>
json_image() {
  JSON_FILE="$1" JSON_SVC="$2" JSON_FIELD="$3" node --input-type=commonjs -e '
    const fs = require("fs");
    const o = JSON.parse(fs.readFileSync(process.env.JSON_FILE, "utf8"));
    const img = o.images && o.images[process.env.JSON_SVC];
    const v = typeof img === "string" ? (process.env.JSON_FIELD === "digest" ? img : "") : img && img[process.env.JSON_FIELD];
    process.stdout.write(v === undefined || v === null ? "" : String(v));
  '
}

run_planner() {
  # $@ passed through to scripts/update-plan.ts; echoes plan JSON.
  # Caller captures rc: 0 ok, 3 refusal, other = error.
  PDW_ALLOW_MAJOR="$ALLOW_MAJOR" PDW_FREE_BYTES="${FREE_BYTES:-}" \
    PDW_REQUIRED_BYTES="${PDW_REQUIRED_BYTES:-0}" \
    "$TSX" "$ROOT/scripts/update-plan.ts" "$@"
}

wait_healthy() {
  # $1 = override compose file (paired with the base via compose_cmd).
  # Returns 0 when all four services report healthy. Fail-closed (BUG-22):
  # a service without a healthcheck has no .State.Health, so its status
  # falls back to .State.Status (running/created/...) and never counts as
  # healthy; the update rolls back instead of trusting a bare "running".
  # (All four canonical services define healthchecks in compose.yaml.)
  local compose="$1" deadline ok svc cid status
  deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
  while :; do
    ok=1
    for svc in "${SERVICES[@]}"; do
      cid="$(compose_cmd "$compose" ps -q "$svc" 2>/dev/null || true)"
      status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || true)"
      case "$status" in
        healthy) ;;
        *) ok=0 ;;
      esac
    done
    [ "$ok" = 1 ] && return 0
    [ "$(date +%s)" -ge "$deadline" ] && return 1
    sleep 2
  done
}

resolve_volume_dir() {
  # $1 = env override value, $2 = volume suffix (app-data|portal-state), $3 = env name,
  # $4 = optional (1 = print nothing instead of dying when unresolvable; legacy portal-state)
  local override="$1" suffix="$2" env_name="$3" optional="${4:-0}" mountpoint=""
  if [ -n "$override" ]; then
    printf '%s' "$override"
    return 0
  fi
  mountpoint="$(docker volume inspect --format '{{.Mountpoint}}' "${PROJECT}_${suffix}" 2>/dev/null || true)"
  [ -z "$mountpoint" ] && mountpoint="$(docker volume inspect --format '{{.Mountpoint}}' "$suffix" 2>/dev/null || true)"
  if [ -z "$mountpoint" ]; then
    [ "$optional" = "1" ] && return 0
    die "cannot resolve volume ${PROJECT}_${suffix}; set ${env_name}"
  fi
  printf '%s' "$mountpoint"
}

try_restart_previous() {
  # Best-effort: put the pre-update release back up (used when we stopped the
  # stack but cannot proceed). Non-zero when it could not be restarted.
  if [ -f "$STATE_DIR/current.json" ]; then
    local prev_pinned="$WORKDIR/restart-previous.yaml"
    node "$ROOT/scripts/pin-images.mjs" "$STATE_DIR/current.json" "$COMPOSE_FILE" > "$prev_pinned" 2>/dev/null || return 1
    compose_cmd "$prev_pinned" up -d --no-build
  else
    docker compose -p "$PROJECT" -f "$BASE_COMPOSE_FILE" -f "$COMPOSE_FILE" up -d --no-build
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    --manifest) [ $# -ge 2 ] || usage; MANIFEST_ARG="$2"; shift 2 ;;
    --init-current) [ $# -ge 2 ] || usage; INIT_CURRENT="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --allow-major) ALLOW_MAJOR=1; shift ;;
    -h|--help) usage ;;
    *) printf '[update] unknown argument: %s\n' "$1" >&2; usage ;;
  esac
done

[ -x "$TSX" ] || die "tsx not found at $TSX — run npm ci in this checkout first"

# Free-space probe (fail-closed): a failed df must not degrade into "no space
# requirement" in the planner. Probe the state dir when it exists, else the repo.
FREE_TARGET="$ROOT"
[ -d "$STATE_DIR" ] && FREE_TARGET="$STATE_DIR"
FREE_BYTES="$(df -PB1 "$FREE_TARGET" 2>/dev/null | awk 'NR==2{print $4}' || true)"
[ -n "$FREE_BYTES" ] || die "cannot determine free disk space (df failed on $FREE_TARGET); refusing (fail-closed)"

# Serialize applies: one updater at a time per state dir. Dry-run takes no lock
# and creates nothing (no state/backup directories, no lock file).
if [ "$DRY_RUN" != 1 ]; then
  command -v flock >/dev/null 2>&1 || die "flock not found (util-linux); refusing to run unlocked"
  mkdir -p "$STATE_DIR"
  exec 9>"$STATE_DIR/update.lock"
  flock -n 9 || die "another update.sh run holds $STATE_DIR/update.lock; refusing concurrent run"
fi

# One-time bootstrap: record what is already installed as the current release
# so later updates have a rollback target. Does not touch Docker at all.
if [ -n "$INIT_CURRENT" ]; then
  [ -f "$INIT_CURRENT" ] || die "init-current file not found: $INIT_CURRENT"
  mkdir -p "$STATE_DIR"
  "$TSX" "$ROOT/scripts/update-plan.ts" --normalize "$INIT_CURRENT" > "$WORKDIR/boot.json" \
    || die "init-current manifest is invalid: $INIT_CURRENT"
  write_atomic "$WORKDIR/boot.json" "$STATE_DIR/current.json"
  log "bootstrapped current.json from $INIT_CURRENT (version $(json_get "$STATE_DIR/current.json" version))"
  exit 0
fi

[ -n "$MANIFEST_ARG" ] || usage

# Fetch the candidate manifest (local path or https URL).
MANIFEST_FILE="$WORKDIR/manifest.json"
case "$MANIFEST_ARG" in
  http://*|https://*)
    command -v curl >/dev/null 2>&1 || die "curl required to fetch manifest URL"
    curl -fsSL -o "$MANIFEST_FILE" "$MANIFEST_ARG" || die "failed to fetch manifest: $MANIFEST_ARG"
    ;;
  *)
    [ -f "$MANIFEST_ARG" ] || die "manifest file not found: $MANIFEST_ARG"
    cp "$MANIFEST_ARG" "$MANIFEST_FILE"
    ;;
esac

CURRENT_ARG="-"
[ -f "$STATE_DIR/current.json" ] && CURRENT_ARG="$STATE_DIR/current.json"

# --- Plan (pure; fail-closed) -------------------------------------------------
PLAN_FILE="$WORKDIR/plan.json"
PLAN_RC=0
run_planner --plan "$MANIFEST_FILE" "$CURRENT_ARG" > "$PLAN_FILE" 2> "$WORKDIR/plan.err" || PLAN_RC=$?
if [ "$PLAN_RC" = 3 ]; then
  cat "$PLAN_FILE"
  log "REFUSED by planner (see reasons above); nothing was changed" >&2
  exit 3
fi
[ "$PLAN_RC" = 0 ] || { cat "$WORKDIR/plan.err" >&2; die "planner failed (rc=$PLAN_RC)"; }

ACTION="$(json_get "$PLAN_FILE" action)"
TO_VERSION="$(json_get "$PLAN_FILE" toVersion)"
FROM_VERSION="$(json_get "$PLAN_FILE" fromVersion)"

if [ "$ACTION" = "already-current" ]; then
  log "already-current: version ${TO_VERSION:-unknown} digest set is installed; nothing to do"
  exit 0
fi
[ "$ACTION" = "apply" ] || die "unexpected planner action: $ACTION"

if [ "$DRY_RUN" = 1 ]; then
  log "dry-run: would apply ${FROM_VERSION:-<none>} -> ${TO_VERSION} (mode=${PDW_UPDATE_MODE:-auto}, channel=${PDW_UPDATE_CHANNEL:-stable}); no Docker commands run and signatures NOT verified in dry-run"
  exit 0
fi

mkdir -p "$STATE_DIR" "$BACKUP_DIR"

# Normalised candidate (stored as current.json only after a healthy apply).
NORMALIZED_FILE="$WORKDIR/normalized.json"
"$TSX" "$ROOT/scripts/update-plan.ts" --normalize "$MANIFEST_FILE" > "$NORMALIZED_FILE" \
  || die "candidate manifest failed normalisation"

# --- Verify signatures (D5, fail-closed, before touching the stack) ----------
if [ "${PDW_REQUIRE_SIGNATURES:-1}" != "0" ]; then
  command -v cosign >/dev/null 2>&1 || die "cosign not found; signature verification is required (set PDW_REQUIRE_SIGNATURES=0 only for testing)"
  for svc in "${SERVICES[@]}"; do
    repo="$(json_image "$NORMALIZED_FILE" "$svc" repository)"
    digest="$(json_image "$NORMALIZED_FILE" "$svc" digest)"
    [ -n "$repo" ] && [ -n "$digest" ] || die "normalised manifest missing image for $svc"
    log "verifying signature: ${repo}@${digest}"
    cosign verify --certificate-oidc-issuer "$COSIGN_OIDC_ISSUER" \
      --certificate-identity-regexp "$COSIGN_IDENTITY_REGEXP" \
      "${repo}@${digest}" >"$WORKDIR/cosign.out" 2>"$WORKDIR/cosign.err" \
      || { cat "$WORKDIR/cosign.err" >&2; die "signature verification FAILED for ${svc} (${repo}@${digest}); refusing to apply"; }
  done
fi

command -v docker >/dev/null 2>&1 || die "docker CLI not found on this host"

# --- Pin digests and pull (old stack still running if this fails) -------------
PINNED_FILE="$STATE_DIR/compose.pinned.yaml"
PINNED_TMP="${PINNED_FILE}.tmp.$$"
node "$ROOT/scripts/pin-images.mjs" "$NORMALIZED_FILE" "$COMPOSE_FILE" > "$PINNED_TMP" \
  || { rm -f "$PINNED_TMP"; die "failed to pin images from $COMPOSE_FILE + manifest"; }
mv "$PINNED_TMP" "$PINNED_FILE"

log "applying ${FROM_VERSION:-<none>} -> ${TO_VERSION} (project $PROJECT)"
log "pulling pinned digest set..."
compose_cmd "$PINNED_FILE" pull \
  || die "docker pull failed; current stack untouched"

# --- Quiesce and back up mutable state ---------------------------------------
APP_DATA_DIR="$(resolve_volume_dir "${PDW_APP_DATA_DIR:-}" app-data PDW_APP_DATA_DIR)"
# portal-state is legacy (pre-Phase-4 stacks only): back it up best-effort when
# present, never fail the update over it. app-data above stays mandatory.
PORTAL_STATE_DIR="$(resolve_volume_dir "${PDW_PORTAL_STATE_DIR:-}" portal-state PDW_PORTAL_STATE_DIR 1 || true)"
if [ -z "$PORTAL_STATE_DIR" ] || [ ! -d "$PORTAL_STATE_DIR" ]; then
  PORTAL_STATE_DIR=""
  log "skipping portal-state backup (volume not present)"
fi
APP_PARENT="$(dirname "$APP_DATA_DIR")"; APP_BASE="$(basename "$APP_DATA_DIR")"
PORTAL_PARENT=""; PORTAL_BASE=""
if [ -n "$PORTAL_STATE_DIR" ]; then
  PORTAL_PARENT="$(dirname "$PORTAL_STATE_DIR")"; PORTAL_BASE="$(basename "$PORTAL_STATE_DIR")"
fi

log "stopping services (quiesce)..."
compose_cmd "$PINNED_FILE" stop \
  || die "stop failed; aborting before backup/recreate (stack may be partially stopped — check with docker compose ps; no backup was taken)"

mkdir -p "$APP_DATA_DIR"
BACKUP_FILE="$BACKUP_DIR/backup-$(date +%Y%m%d%H%M%S)-$$.tar.gz"
BACKUP_ARGS=(-C "$APP_PARENT" "$APP_BASE")
if [ -n "$PORTAL_STATE_DIR" ]; then
  mkdir -p "$PORTAL_STATE_DIR"
  BACKUP_ARGS+=(-C "$PORTAL_PARENT" "$PORTAL_BASE")
  log "backing up app-data + portal-state -> $BACKUP_FILE"
else
  log "backing up app-data -> $BACKUP_FILE"
fi
if ! tar -czf "$BACKUP_FILE" "${BACKUP_ARGS[@]}"; then
  log "backup FAILED; attempting to restart the previous stack"
  try_restart_previous || true
  die "backup failed; previous-stack restart attempted (possible partial backup: $BACKUP_FILE)"
fi

# --- Recreate and health-gate --------------------------------------------------
log "recreating services from pinned compose..."
UP_FAILED=0
compose_cmd "$PINNED_FILE" up -d --no-build || UP_FAILED=1

if [ "$UP_FAILED" = 0 ] && wait_healthy "$PINNED_FILE"; then
  : # healthy candidate — fall through to state rotation below
else
  if [ "$UP_FAILED" = 1 ]; then
    printf '[update] APPLY FAILED: docker up failed for %s — rolling back\n' "$TO_VERSION" >&2
  else
    printf '[update] HEALTH GATE FAILED for %s — rolling back\n' "$TO_VERSION" >&2
  fi
  compose_cmd "$PINNED_FILE" stop >/dev/null 2>&1 || true

  if [ -f "$STATE_DIR/current.json" ]; then
    # Rollback target is the pre-update current release (still on disk).
    RB_FILE="$WORKDIR/rollback.json"
    RB_RC=0
    run_planner --rollback "$STATE_DIR/current.json" "$MANIFEST_FILE" > "$RB_FILE" 2> "$WORKDIR/rollback.err" || RB_RC=$?
    RB_RESTORE=""
    [ -s "$RB_FILE" ] && RB_RESTORE="$(json_get "$RB_FILE" restoreBackup 2>/dev/null || true)"
    # Fail-closed: restore the backup unless the rollback plan explicitly said
    # no restore (a planner failure must never skip the restore).
    if [ "$RB_RC" != 0 ] || [ "$RB_RESTORE" != "false" ]; then
      if [ "$RB_RC" != 0 ]; then
        cat "$WORKDIR/rollback.err" >&2
        log "rollback planner failed (rc=$RB_RC); restoring backup (safe direction)"
      else
        log "candidate raised dataVersion: restoring backup $BACKUP_FILE before rollback up"
      fi
      find "$APP_DATA_DIR" -mindepth 1 -delete
      if [ -n "$PORTAL_STATE_DIR" ]; then
        find "$PORTAL_STATE_DIR" -mindepth 1 -delete
      fi
      tar -xzf "$BACKUP_FILE" -C "$APP_PARENT" "$APP_BASE" \
        || die "backup restore FAILED for app-data; manual intervention required"
      if [ -n "$PORTAL_STATE_DIR" ]; then
        tar -xzf "$BACKUP_FILE" -C "$PORTAL_PARENT" "$PORTAL_BASE" \
          || die "backup restore FAILED for portal-state; manual intervention required"
      fi
    fi
    ROLLBACK_PINNED="$STATE_DIR/compose.rollback.yaml"
    ROLLBACK_TMP="${ROLLBACK_PINNED}.tmp.$$"
    node "$ROOT/scripts/pin-images.mjs" "$STATE_DIR/current.json" "$COMPOSE_FILE" > "$ROLLBACK_TMP" \
      || { rm -f "$ROLLBACK_TMP"; die "cannot pin rollback compose; manual intervention required"; }
    mv "$ROLLBACK_TMP" "$ROLLBACK_PINNED"
    compose_cmd "$ROLLBACK_PINNED" up -d --no-build \
      || die "rollback up failed; manual intervention required (backup at $BACKUP_FILE)"
    if wait_healthy "$ROLLBACK_PINNED"; then
      log "rollback healthy: previous release restored (backup kept at $BACKUP_FILE)"
    else
      printf '[update] ERROR: rollback did NOT become healthy; manual intervention required (backup at %s)\n' "$BACKUP_FILE" >&2
    fi
  else
    printf '[update] ERROR: no previous release to roll back to (first install); services left stopped, backup at %s\n' "$BACKUP_FILE" >&2
  fi
  exit 4
fi

# --- Success: rotate state (keep last-good previous set, D6) ------------------
if [ -f "$STATE_DIR/current.json" ]; then
  write_atomic "$STATE_DIR/current.json" "$STATE_DIR/previous.json"
fi
write_atomic "$NORMALIZED_FILE" "$STATE_DIR/current.json"

# Prune backups to the newest KEEP_BACKUPS (current.json/previous.json stay).
# Image pruning is deliberately NOT automatic: the previous digest set stays
# pullable/present for rollback until the NEXT successful update rotates it
# (docs/AUTO-UPDATE.md D6); operators prune dangling images manually.
if [ "$KEEP_BACKUPS" -ge 0 ] 2>/dev/null; then
  ls -t "$BACKUP_DIR"/backup-*.tar.gz 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | \
    while read -r old; do rm -f "$old"; done || true
fi

log "update applied and healthy: ${FROM_VERSION:-<none>} -> ${TO_VERSION}"
log "state: current=$(json_get "$STATE_DIR/current.json" version) in $STATE_DIR/current.json; backup: $BACKUP_FILE"
exit 0
