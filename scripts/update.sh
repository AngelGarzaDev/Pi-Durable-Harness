#!/usr/bin/env bash
# Short host updater (simplification report Phase 6). Runs ON THE DOCKER HOST (containers get no
# docker.sock): back up the volumes, pull the published images for ${PDW_TAG:-stable}, verify each
# image's cosign signature by digest against this repo's publish-images workflow identity, recreate
# the stack, wait for health checks, and print the previous digests for rollback.
#
# Usage: scripts/update.sh [--dry-run]
# Key env: PDW_PROJECT (project name, default pi-durable-web — must match the running stack),
# PDW_ENV_FILE (compose env file, default <repo>/.env), PDW_IMAGE_PREFIX / PDW_TAG (image repo and
# channel tag, defaults ghcr.io/angelgarzadev/pi-durable-harness / stable), PDW_WITH_ANDROID=1 to
# also pull/verify runner-android, PDW_UPDATE_BACKUP_DIR (default <repo>/backups),
# PDW_UPDATE_WAIT_S (health wait timeout, default 300), PDW_REQUIRE_SIGNATURES=0 waives cosign
# (testing only), PDW_COSIGN_IDENTITY_REGEXP / PDW_COSIGN_OIDC_ISSUER (keyless identity overrides).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT="${PDW_PROJECT:-pi-durable-web}"
ENV_FILE="${PDW_ENV_FILE:-$ROOT/.env}"
PREFIX="${PDW_IMAGE_PREFIX:-ghcr.io/angelgarzadev/pi-durable-harness}"
TAG="${PDW_TAG:-stable}"
BACKUP_DIR="${PDW_UPDATE_BACKUP_DIR:-$ROOT/backups}"
SERVICES=(app runner browser egress)
[ "${PDW_WITH_ANDROID:-0}" = "1" ] && SERVICES+=(runner-android)
COSIGN_IDENTITY_REGEXP="${PDW_COSIGN_IDENTITY_REGEXP:-^https://github\\.com/AngelGarzaDev/Pi-Durable-Harness/\\.github/workflows/publish-images\\.yml@(refs/heads/main|refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+)$}"
COSIGN_OIDC_ISSUER="${PDW_COSIGN_OIDC_ISSUER:-https://token.actions.githubusercontent.com}"
WAIT_S="${PDW_UPDATE_WAIT_S:-300}"
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

log() { printf '[update] %s\n' "$*"; }
die() { printf '[update] ERROR: %s\n' "$*" >&2; exit 1; }
run() { if [ "$DRY_RUN" = "1" ]; then log "+ $*"; else "$@"; fi; }
compose() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f "$ROOT/compose.yaml" "$@"; }
image_ref() { printf '%s/%s:%s' "$PREFIX" "$1" "$TAG"; }
digest_of() { docker image inspect --format '{{index .RepoDigests 0}}' "$1" 2>/dev/null || true; }

if [ "$DRY_RUN" != "1" ]; then
	command -v docker >/dev/null 2>&1 || die "docker not found"
	[ "${PDW_REQUIRE_SIGNATURES:-1}" != "0" ] && { command -v cosign >/dev/null 2>&1 || die "cosign not found (set PDW_REQUIRE_SIGNATURES=0 only for testing)"; }
fi

# Previous digests (for the rollback printout at the end).
declare -A PREV=()
if [ "$DRY_RUN" != "1" ]; then
	for svc in "${SERVICES[@]}"; do
		PREV[$svc]="$(digest_of "$(image_ref "$svc")")"
		[ -z "${PREV[$svc]}" ] && PREV[$svc]="none (never pulled)"
	done
fi

# Back up both volumes (the app image's tar does the work). Pull it first so the tool exists.
if [ "$DRY_RUN" != "1" ]; then docker pull -q "$(image_ref app)" >/dev/null || die "pulling the app image for backup failed"; fi
mkdir -p "$BACKUP_DIR" 2>/dev/null || true
TS="$(date +%Y%m%d%H%M%S)"
for vol in app-data workspace; do
	name="${PROJECT}_${vol}"
	if [ "$DRY_RUN" = "1" ]; then
		log "+ docker run --rm --entrypoint tar -v ${name}:/src:ro -v ${BACKUP_DIR}:/backup $(image_ref app) czf /backup/${name}-${TS}.tar.gz -C /src ."
	elif docker volume inspect "$name" >/dev/null 2>&1; then
		log "backing up ${name} -> ${BACKUP_DIR}/${name}-${TS}.tar.gz"
		docker run --rm --entrypoint tar -v "$name:/src:ro" -v "$BACKUP_DIR:/backup" "$(image_ref app)" czf "/backup/${name}-${TS}.tar.gz" -C /src . \
			|| die "backup of ${name} failed; refusing to update"
	else
		log "skipping backup: volume ${name} not present"
	fi
done

# Pull and verify every image by digest.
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

# Recreate and wait for every service's health check.
run compose up -d --wait --wait-timeout "$WAIT_S"

log "previous digests (rollback: docker tag <repo>@<digest> <repo>:previous, then PDW_TAG=previous docker compose up -d):"
if [ "$DRY_RUN" = "1" ]; then
	for svc in "${SERVICES[@]}"; do log "  ${svc}: dry-run"; done
else
	for svc in "${SERVICES[@]}"; do log "  ${svc}: ${PREV[$svc]}"; done
fi
log "done. Backups in ${BACKUP_DIR} (newest ${TS})."
