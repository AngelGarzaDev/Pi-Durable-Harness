#!/usr/bin/env bash
# Short host updater (simplification report Phase 6). Runs ON THE DOCKER HOST (containers get no
# docker.sock): pull the published images for the effective PDW_TAG, verify each image's cosign
# signature by digest against this repo's publish-images workflow identity, back up the volumes
# (app stopped, so app-data is not tarred live), recreate the stack, wait for health checks, and
# on a failed health wait automatically roll back to the previous digests (tagged :previous).
#
# Usage: scripts/update.sh [--dry-run]
# Key env: PDW_PROJECT (project name, default pi-durable-web — must match the running stack),
# PDW_ENV_FILE (compose env file, default <repo>/.env), PDW_IMAGE_PREFIX / PDW_TAG (image repo and
# channel tag, defaults ghcr.io/angelgarzadev/pi-durable-harness / stable), PDW_WITH_ANDROID=1 to
# also pull/verify runner-android, PDW_UPDATE_BACKUP_DIR (default <repo>/backups),
# PDW_UPDATE_WAIT_S (health wait timeout, default 300), PDW_UPDATE_LOCK_FILE (default
# /tmp/pdw-update.lock; a second concurrent run refuses), PDW_REQUIRE_SIGNATURES=0 waives cosign
# (testing only), PDW_COSIGN_IDENTITY_REGEXP / PDW_COSIGN_OIDC_ISSUER (keyless identity overrides).
#
# Effective PDW_PROJECT/PDW_IMAGE_PREFIX/PDW_TAG resolution (post-merge review #1): the shell value
# wins when set, else the value in PDW_ENV_FILE, else the default above. The effective values are
# EXPORTED before any compose call, so the images this script pulls and verifies are exactly the
# images compose recreates (compose interpolates the exported shell values over the env file).
# When the shell and the env file disagree, the shell value wins and a warning is printed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${PDW_ENV_FILE:-$ROOT/.env}"

log() { printf '[update] %s\n' "$*"; }
die() { printf '[update] ERROR: %s\n' "$*" >&2; exit 1; }

# Last KEY=value line of the env file (simple KEY=value files only), quotes and CR stripped.
env_file_value() {
	local key="$1" value=""
	[ -f "$ENV_FILE" ] || return 0
	value="$(sed -n "s/^${key}=//p" "$ENV_FILE" | tail -n 1 | tr -d '\r')"
	case "$value" in
		\"*\") value="${value#\"}"; value="${value%\"}" ;;
		\'*\') value="${value#\'}"; value="${value%\'}" ;;
	esac
	printf '%s' "$value"
}

# pick KEY DEFAULT: shell env, else env file, else default. Warns when shell and file disagree.
pick() {
	local key="$1" def="$2" shell_val file_val
	shell_val="${!key:-}"
	file_val="$(env_file_value "$key")"
	if [ -n "$shell_val" ] && [ -n "$file_val" ] && [ "$shell_val" != "$file_val" ]; then
		log "WARNING: ${key} is '${shell_val}' in the environment but '${file_val}' in ${ENV_FILE}; using the environment value (exported to compose)"
	fi
	if [ -n "$shell_val" ]; then printf '%s' "$shell_val";
	elif [ -n "$file_val" ]; then printf '%s' "$file_val";
	else printf '%s' "$def"; fi
}

PROJECT="$(pick PDW_PROJECT pi-durable-web)"
PREFIX="$(pick PDW_IMAGE_PREFIX ghcr.io/angelgarzadev/pi-durable-harness)"
TAG="$(pick PDW_TAG stable)"
export PDW_PROJECT="$PROJECT" PDW_IMAGE_PREFIX="$PREFIX" PDW_TAG="$TAG"
log "project=${PROJECT} images=${PREFIX}/<svc>:${TAG} env_file=${ENV_FILE}"

BACKUP_DIR="${PDW_UPDATE_BACKUP_DIR:-$ROOT/backups}"
SERVICES=(app runner browser egress)
[ "${PDW_WITH_ANDROID:-0}" = "1" ] && SERVICES+=(runner-android)
COSIGN_IDENTITY_REGEXP="${PDW_COSIGN_IDENTITY_REGEXP:-^https://github\\.com/AngelGarzaDev/Pi-Durable-Harness/\\.github/workflows/publish-images\\.yml@(refs/heads/main|refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+)$}"
COSIGN_OIDC_ISSUER="${PDW_COSIGN_OIDC_ISSUER:-https://token.actions.githubusercontent.com}"
WAIT_S="${PDW_UPDATE_WAIT_S:-300}"
LOCK_FILE="${PDW_UPDATE_LOCK_FILE:-/tmp/pdw-update.lock}"
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

run() { if [ "$DRY_RUN" = "1" ]; then log "+ $*"; else "$@"; fi; }
compose() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f "$ROOT/compose.yaml" "$@"; }
image_ref() { printf '%s/%s:%s' "$PREFIX" "$1" "$TAG"; }
digest_of() { docker image inspect --format '{{index .RepoDigests 0}}' "$1" 2>/dev/null || true; }

if [ "$DRY_RUN" != "1" ]; then
	command -v docker >/dev/null 2>&1 || die "docker not found"
	[ "${PDW_REQUIRE_SIGNATURES:-1}" != "0" ] && { command -v cosign >/dev/null 2>&1 || die "cosign not found (set PDW_REQUIRE_SIGNATURES=0 only for testing)"; }
	# One updater at a time (timer + manual runs must not overlap).
	if command -v flock >/dev/null 2>&1; then
		exec 9>"$LOCK_FILE" || die "cannot open lock file ${LOCK_FILE}"
		flock -n 9 || die "another update.sh run holds ${LOCK_FILE}; refusing to run concurrently"
	else
		log "WARNING: flock not found; running without the single-instance lock"
	fi
fi

# Previous digests (for the automatic rollback if the health wait fails).
declare -A PREV=()
if [ "$DRY_RUN" != "1" ]; then
	for svc in "${SERVICES[@]}"; do
		PREV[$svc]="$(digest_of "$(image_ref "$svc")")"
		[ -z "${PREV[$svc]}" ] && PREV[$svc]="none (never pulled)"
	done
fi

# Pull and verify every image by digest FIRST (post-merge review #2: never execute an unverified
# image, not even the tar used for backups below).
for svc in "${SERVICES[@]}"; do
	run docker pull "$(image_ref "$svc")"
done
if [ "${PDW_REQUIRE_SIGNATURES:-1}" != "0" ]; then
	for svc in "${SERVICES[@]}"; do
		if [ "$DRY_RUN" = "1" ]; then
			log "+ cosign verify --certificate-oidc-issuer ${COSIGN_OIDC_ISSUER} --certificate-identity-regexp ${COSIGN_IDENTITY_REGEXP} ${PREFIX}/${svc}@sha256:<digest-after-pull>"
		else
			digest="$(digest_of "$(image_ref "$svc")")"
			[ -n "$digest" ] || die "no digest recorded for ${svc} after pull"
			log "verifying ${digest}"
			cosign verify --certificate-oidc-issuer "$COSIGN_OIDC_ISSUER" --certificate-identity-regexp "$COSIGN_IDENTITY_REGEXP" "$digest" >/dev/null \
				|| die "signature verification FAILED for ${svc} (${digest}); refusing to update"
		fi
	done
fi

# Back up both volumes with the now-verified app image's tar. The app is stopped first so
# app-data is not tarred while live (post-merge review #7); it stays stopped until the recreate
# below (or is started again if the backup fails).
mkdir -p "$BACKUP_DIR" 2>/dev/null || true
TS="$(date +%Y%m%d%H%M%S)"
if [ "$DRY_RUN" = "1" ]; then
	log "+ compose stop app (quiesce app-data before backup)"
else
	compose stop app || die "stopping the app for backup failed; refusing to update"
fi
for vol in app-data workspace; do
	name="${PROJECT}_${vol}"
	if [ "$DRY_RUN" = "1" ]; then
		log "+ docker run --rm --entrypoint tar -v ${name}:/src:ro -v ${BACKUP_DIR}:/backup $(image_ref app) czf /backup/${name}-${TS}.tar.gz -C /src ."
	elif docker volume inspect "$name" >/dev/null 2>&1; then
		log "backing up ${name} -> ${BACKUP_DIR}/${name}-${TS}.tar.gz"
		if ! docker run --rm --entrypoint tar -v "$name:/src:ro" -v "$BACKUP_DIR:/backup" "$(image_ref app)" czf "/backup/${name}-${TS}.tar.gz" -C /src .; then
			compose start app >/dev/null 2>&1 || true
			die "backup of ${name} failed; refusing to update (app restarted)"
		fi
	else
		log "skipping backup: volume ${name} not present"
	fi
done

# Recreate and wait for every service's health check. On failure, roll back: tag each previous
# digest as <prefix>/<svc>:previous and recreate with PDW_TAG=previous (post-merge review #8).
if [ "$DRY_RUN" = "1" ]; then
	log "+ compose up -d --wait --wait-timeout ${WAIT_S} (on health failure: tag previous digests :previous and recreate)"
else
	if ! compose up -d --wait --wait-timeout "$WAIT_S"; then
		log "health wait FAILED — rolling back to the previous digests (tagged :previous)"
		rolled=0
		for svc in "${SERVICES[@]}"; do
			prev="${PREV[$svc]:-}"
			case "$prev" in
				*@sha256:*)
					docker tag "$prev" "${PREFIX}/${svc}:previous" \
						&& log "tagged ${prev} as ${PREFIX}/${svc}:previous" || log "WARNING: could not tag previous ${svc} image"
					rolled=1 ;;
				*) log "no previous digest for ${svc} (${prev}); nothing to roll back to" ;;
			esac
		done
		if [ "$rolled" = "1" ]; then
			if ( export PDW_TAG=previous; compose up -d --wait --wait-timeout "$WAIT_S" ); then
				die "update failed its health wait; rolled back to the previous images (tagged :previous)"
			fi
			die "update failed its health wait AND the rollback failed too; previous images are tagged :previous — investigate manually"
		fi
		die "update failed its health wait and no previous digests exist to roll back to"
	fi
fi

log "previous digests (rollback tags: docker tag <repo>@<digest> <repo>:previous, then PDW_TAG=previous docker compose up -d):"
if [ "$DRY_RUN" = "1" ]; then
	for svc in "${SERVICES[@]}"; do log "  ${svc}: dry-run"; done
else
	for svc in "${SERVICES[@]}"; do log "  ${svc}: ${PREV[$svc]}"; done
fi
log "done. Backups in ${BACKUP_DIR} (newest ${TS})."
