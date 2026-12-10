#!/usr/bin/env bash
# AU3 host updater (docs/AUTO-UPDATE.md, decisions D1-D6 adopted 2026-12-10).
# Runs ON THE DOCKER HOST, never inside the app containers (no docker.sock in
# containers; D4). Applies a published, cosign-signed digest set atomically:
# verify signatures -> pull exact digests -> quiesce -> back up app-data and
# portal-state -> recreate all four services from a digest-pinned compose ->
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
# PDW_COMPOSE_FILE (default compose.registry.yaml), PDW_HEALTH_TIMEOUT_S (180),
# PDW_KEEP_BACKUPS (2), PDW_REQUIRED_BYTES, PDW_REQUIRE_SIGNATURES (0 waives
# cosign; testing only), PDW_APP_DATA_DIR / PDW_PORTAL_STATE_DIR (override the
# named-volume mountpoint lookup; testing/non-standard layouts).
#
# Exit codes: 0 ok (applied / already-current / dry-run / bootstrapped),
# 3 refused by planner, 4 health gate failed and rollback attempted,
# 1 usage / IO / verification error before any change.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TSX="$ROOT/node_modules/.bin/tsx"
SERVICES=(app runner browser portal)

PROJECT="${PDW_PROJECT:-pi-durable-web}"
STATE_DIR="${PDW_UPDATE_STATE_DIR:-$ROOT/update-state}"
BACKUP_DIR="${PDW_UPDATE_BACKUP_DIR:-$STATE_DIR/backups}"
COMPOSE_FILE="${PDW_COMPOSE_FILE:-$ROOT/compose.registry.yaml}"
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
    "$TSX" "$ROOT/scripts/update-plan.ts" "$@"
}

wait_healthy() {
  # $1 = compose file. Returns 0 when all four services report healthy/running.
  local compose="$1" deadline ok svc cid status
  deadline=$(( $(date +%s) + HEALTH_TIMEOUT ))
  while :; do
    ok=1
    for svc in "${SERVICES[@]}"; do
      cid="$(docker compose -p "$PROJECT" -f "$compose" ps -q "$svc" 2>/dev/null || true)"
      status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || true)"
      case "$status" in
        healthy|running) ;;
        *) ok=0 ;;
      esac
    done
    [ "$ok" = 1 ] && return 0
    [ "$(date +%s)" -ge "$deadline" ] && return 1
    sleep 2
  done
}

resolve_volume_dir() {
  # $1 = env override value, $2 = volume suffix (app-data|portal-state), $3 = env name
  local override="$1" suffix="$2" env_name="$3" mountpoint=""
  if [ -n "$override" ]; then
    printf '%s' "$override"
    return 0
  fi
  mountpoint="$(docker volume inspect --format '{{.Mountpoint}}' "${PROJECT}_${suffix}" 2>/dev/null || true)"
  [ -z "$mountpoint" ] && mountpoint="$(docker volume inspect --format '{{.Mountpoint}}' "$suffix" 2>/dev/null || true)"
  [ -n "$mountpoint" ] || die "cannot resolve volume ${PROJECT}_${suffix}; set ${env_name}"
  printf '%s' "$mountpoint"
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

mkdir -p "$STATE_DIR" "$BACKUP_DIR"
FREE_BYTES="$(df -PB1 "$STATE_DIR" 2>/dev/null | awk 'NR==2{print $4}' || true)"

# One-time bootstrap: record what is already installed as the current release
# so later updates have a rollback target. Does not touch Docker at all.
if [ -n "$INIT_CURRENT" ]; then
  [ -f "$INIT_CURRENT" ] || die "init-current file not found: $INIT_CURRENT"
  "$TSX" "$ROOT/scripts/update-plan.ts" --normalize "$INIT_CURRENT" > "$WORKDIR/boot.json" \
    || die "init-current manifest is invalid: $INIT_CURRENT"
  cp "$WORKDIR/boot.json" "$STATE_DIR/current.json"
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
  log "dry-run: would apply ${FROM_VERSION:-<none>} -> ${TO_VERSION} (mode=${PDW_UPDATE_MODE:-auto}, channel=${PDW_UPDATE_CHANNEL:-stable}); no Docker commands run"
  exit 0
fi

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
    cosign verify "${repo}@${digest}" >/dev/null 2>&1 \
      || die "signature verification FAILED for ${svc} (${repo}@${digest}); refusing to apply"
  done
fi

command -v docker >/dev/null 2>&1 || die "docker CLI not found on this host"

# --- Pin digests and pull (old stack still running if this fails) -------------
PINNED_FILE="$STATE_DIR/compose.pinned.yaml"
node "$ROOT/scripts/pin-images.mjs" "$MANIFEST_FILE" "$COMPOSE_FILE" > "$PINNED_FILE" \
  || die "failed to pin images from $COMPOSE_FILE + manifest"

log "applying ${FROM_VERSION:-<none>} -> ${TO_VERSION} (project $PROJECT)"
log "pulling pinned digest set..."
docker compose -p "$PROJECT" -f "$PINNED_FILE" pull \
  || die "docker pull failed; current stack untouched"

# --- Quiesce and back up mutable state ---------------------------------------
APP_DATA_DIR="$(resolve_volume_dir "${PDW_APP_DATA_DIR:-}" app-data PDW_APP_DATA_DIR)"
PORTAL_STATE_DIR="$(resolve_volume_dir "${PDW_PORTAL_STATE_DIR:-}" portal-state PDW_PORTAL_STATE_DIR)"
APP_PARENT="$(dirname "$APP_DATA_DIR")"; APP_BASE="$(basename "$APP_DATA_DIR")"
PORTAL_PARENT="$(dirname "$PORTAL_STATE_DIR")"; PORTAL_BASE="$(basename "$PORTAL_STATE_DIR")"

log "stopping services (quiesce)..."
docker compose -p "$PROJECT" -f "$COMPOSE_FILE" stop \
  || log "warning: stop returned non-zero (stack may not have been running)"

mkdir -p "$APP_DATA_DIR" "$PORTAL_STATE_DIR"
BACKUP_FILE="$BACKUP_DIR/backup-$(date +%Y%m%d%H%M%S).tar.gz"
log "backing up app-data + portal-state -> $BACKUP_FILE"
tar -czf "$BACKUP_FILE" -C "$APP_PARENT" "$APP_BASE" -C "$PORTAL_PARENT" "$PORTAL_BASE" \
  || die "backup failed; aborting before recreate"

# --- Recreate and health-gate --------------------------------------------------
log "recreating services from pinned compose..."
docker compose -p "$PROJECT" -f "$PINNED_FILE" up -d --no-build \
  || die "docker up failed; previous stack left stopped — investigate, backup at $BACKUP_FILE"

if ! wait_healthy "$PINNED_FILE"; then
  printf '[update] HEALTH GATE FAILED for %s — rolling back\n' "$TO_VERSION" >&2
  docker compose -p "$PROJECT" -f "$PINNED_FILE" stop >/dev/null 2>&1 || true

  if [ -f "$STATE_DIR/current.json" ]; then
    # Rollback target is the pre-update current release (still on disk).
    RB_FILE="$WORKDIR/rollback.json"
    run_planner --rollback "$STATE_DIR/current.json" "$MANIFEST_FILE" > "$RB_FILE" 2>/dev/null || true
    if [ "$(json_get "$RB_FILE" restoreBackup)" = "true" ]; then
      log "candidate raised dataVersion: restoring backup $BACKUP_FILE before rollback up"
      find "$APP_DATA_DIR" -mindepth 1 -delete
      find "$PORTAL_STATE_DIR" -mindepth 1 -delete
      tar -xzf "$BACKUP_FILE" -C "$APP_PARENT" "$APP_BASE" \
        || die "backup restore FAILED for app-data; manual intervention required"
      tar -xzf "$BACKUP_FILE" -C "$PORTAL_PARENT" "$PORTAL_BASE" \
        || die "backup restore FAILED for portal-state; manual intervention required"
    fi
    ROLLBACK_PINNED="$STATE_DIR/compose.rollback.yaml"
    node "$ROOT/scripts/pin-images.mjs" "$STATE_DIR/current.json" "$COMPOSE_FILE" > "$ROLLBACK_PINNED" \
      || die "cannot pin rollback compose; manual intervention required"
    docker compose -p "$PROJECT" -f "$ROLLBACK_PINNED" up -d --no-build \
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
  cp "$STATE_DIR/current.json" "$WORKDIR/previous.json"
  mv "$WORKDIR/previous.json" "$STATE_DIR/previous.json"
fi
cp "$NORMALIZED_FILE" "$STATE_DIR/current.json"

# Prune backups to the newest KEEP_BACKUPS (current.json/previous.json stay).
if [ "$KEEP_BACKUPS" -ge 0 ] 2>/dev/null; then
  ls -t "$BACKUP_DIR"/backup-*.tar.gz 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) | \
    while read -r old; do rm -f "$old"; done || true
fi

log "update applied and healthy: ${FROM_VERSION:-<none>} -> ${TO_VERSION}"
log "state: current=$(json_get "$STATE_DIR/current.json" version) in $STATE_DIR/current.json; backup: $BACKUP_FILE"
exit 0
