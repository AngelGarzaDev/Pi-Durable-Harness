#!/usr/bin/env bash
# Short host updater (simplification report Phase 6). Runs ON THE DOCKER HOST (containers get no
# docker.sock): pull the published images for the env file's tag, verify every image's cosign
# signature by digest against this repo's publish-images workflow identity BEFORE using any of
# them, stop app+runner, back up the volumes with the now-verified app image, recreate the stack,
# wait for health checks, and print the previous digests for rollback. If the health wait fails,
# re-tag per service to :previous and recreate once with PDW_TAG=previous (Card J2: core services
# must have a true previous digest; a peripheral without one keeps its just-pulled new digest).
#
# Usage: scripts/update.sh [--dry-run]
# Key env: PDW_ENV_FILE (compose env file, default <repo>/.env). PDW_PROJECT / PDW_IMAGE_PREFIX /
# PDW_TAG are read from that env file (the same file compose uses — never sourced, only the
# whitelisted keys below are parsed) so the updater cannot verify one set of images while compose
# runs another (Report 3 bug 1); they fall back to the shell/defaults only when the env file lacks
# them, and a shell value that disagrees with the env file is fatal. Defaults: project
# pi-durable-web, prefix ghcr.io/angelgarzadev/pi-durable-harness, tag stable.
# PDW_WITH_ANDROID=1 also pulls/verifies runner-android, PDW_UPDATE_BACKUP_DIR (default
# <repo>/backups; also holds the flock lock file), PDW_UPDATE_WAIT_S (health wait timeout, default
# 300), PDW_REQUIRE_SIGNATURES=0 waives cosign (testing only), PDW_COSIGN_IDENTITY_REGEXP /
# PDW_COSIGN_OIDC_ISSUER (keyless identity overrides).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${PDW_ENV_FILE:-$ROOT/.env}"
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
# Card J1: normalize a repo (the part before @) for comparison. Docker emits the same repository
# in several equivalent forms — bare <name>, docker.io/<name>, docker.io/library/<name> (official
# images) and index.docker.io/... — so strip a docker.io/index.docker.io registry prefix, then a
# leading library/ official-image component, and lowercase. ghcr.io/test/app is untouched.
normalize_repo() {
	local r="$1" stripped=1 rest=""
	r="${r%%@*}"
	r="$(printf '%s' "$r" | tr '[:upper:]' '[:lower:]')"
	while [ -n "$r" ] && [ "${#r}" -gt 1 ] && [ "${r: -1}" = "/" ]; do r="${r:0:${#r}-1}"; done
	while [ "$stripped" = "1" ]; do
		stripped=0
		case "$r" in
		docker.io/*) r="${r#docker.io/}"; stripped=1 ;;
		index.docker.io/*) r="${r#index.docker.io/}"; stripped=1 ;;
		esac
	done
	case "$r" in
	library/*)
		rest="${r#library/}"
		case "$rest" in */*) ;; *) r="$rest" ;; esac
		;;
	esac
	printf '%s' "$r"
}
# Card J1: service-aware digest lookup. $1 is the service name (a full image ref is also accepted
# for compatibility, with the service taken from its final path component); $2 is the image ref to
# inspect (default: image_ref for the service). Prints the RepoDigests entry whose repo matches
# ${PREFIX}/<svc> (docker.io-normalized) — never simply the first RepoDigests entry, which can be a different
# repository pulled under another name. Prints nothing when no entry matches.
digest_of() {
	local svc="$1" ref="${2:-}" expected="" candidate="" normalized_expected="" entries=""
	case "$svc" in
	*/*)
		[ -n "$ref" ] || ref="$svc"
		svc="${svc%%@*}"
		svc="${svc##*/}"
		svc="${svc%%:*}"
		;;
	esac
	[ -n "$ref" ] || ref="$(image_ref "$svc")"
	expected="${PREFIX%/}/${svc}"
	normalized_expected="$(normalize_repo "$expected")"
	entries="$(docker image inspect --format '{{range .RepoDigests}}{{.}}{{"\n"}}{{end}}' "$ref" 2>/dev/null || true)"
	while IFS= read -r candidate || [ -n "$candidate" ]; do
		[ -n "$candidate" ] || continue
		if [ "$(normalize_repo "${candidate%%@*}")" = "$normalized_expected" ]; then
			printf '%s\n' "$candidate"
			return 0
		fi
	done <<<"$entries"
	return 0
}

# --- Card 1A: resolve PDW_PROJECT / PDW_IMAGE_PREFIX / PDW_TAG from the env file compose uses. ---
# Parse ONLY those whitelisted keys out of ENV_FILE (never source the file: it is operator-edited
# text, not code this script should execute). Blank lines, #-comments and all other keys are
# ignored; quotes are handled minimally (one surrounding pair of single/double quotes stripped).
# Precedence: the env file is authoritative; a shell value that is set AND differs from the env
# file for the same key is fatal (naming key and both values) — silently verifying images compose
# would not run is exactly Report 3 bug 1. When the env file lacks a key, shell then default wins.
declare -A ENVFILE_VALS=()
if [ -f "$ENV_FILE" ]; then
	while IFS= read -r line || [ -n "$line" ]; do
		line="${line%$'\r'}"
		while [ "${line:0:1}" = " " ] || [ "${line:0:1}" = "$(printf '\t')" ]; do line="${line:1}"; done
		case "$line" in "" | \#*) continue ;; esac
		case "$line" in export\ *) line="${line#export }" ;; esac
		case "$line" in *=*) ;; *) continue ;; esac
		key="${line%%=*}"
		value="${line#*=}"
		# Trim surrounding spaces/tabs from key and (unquoted) value.
		while [ "${key:0:1}" = " " ] || [ "${key:0:1}" = "$(printf '\t')" ]; do key="${key:1}"; done
		while [ "${key: -1}" = " " ] || [ "${key: -1}" = "$(printf '\t')" ]; do key="${key:0:${#key}-1}"; done
		while [ "${value:0:1}" = " " ] || [ "${value:0:1}" = "$(printf '\t')" ]; do value="${value:1}"; done
		while [ "${value: -1}" = " " ] || [ "${value: -1}" = "$(printf '\t')" ]; do value="${value:0:${#value}-1}"; done
		# Minimal quote handling: strip one matching pair of surrounding single/double quotes.
		if [ "${#value}" -ge 2 ]; then
			first="${value:0:1}"
			last="${value: -1}"
			if { [ "$first" = '"' ] && [ "$last" = '"' ]; } || { [ "$first" = "'" ] && [ "$last" = "'" ]; }; then
				value="${value:1:${#value}-2}"
			fi
		fi
		case "$key" in
		PDW_PROJECT | PDW_IMAGE_PREFIX | PDW_TAG) ENVFILE_VALS[$key]="$value" ;;
		esac
	done <"$ENV_FILE"
fi

resolve_setting() { # $1=key $2=default $3=result variable name
	local key="$1" default="$2" out_var="$3" file_val="" shell_val=""
	local -n _shell_ref="$key"
	file_val="${ENVFILE_VALS[$key]:-}"
	shell_val="${_shell_ref:-}"
	if [ -n "$file_val" ]; then
		if [ -n "$shell_val" ] && [ "$shell_val" != "$file_val" ]; then
			die "$key mismatch: shell environment sets '$shell_val' but $ENV_FILE sets '$file_val'; refusing to update (the env file compose uses is authoritative — unset the shell value or fix $ENV_FILE)"
		fi
		printf -v "$out_var" '%s' "$file_val"
	elif [ -n "$shell_val" ]; then
		printf -v "$out_var" '%s' "$shell_val"
	else
		printf -v "$out_var" '%s' "$default"
	fi
}
resolve_setting PDW_PROJECT pi-durable-web PROJECT
resolve_setting PDW_IMAGE_PREFIX ghcr.io/angelgarzadev/pi-durable-harness PREFIX
resolve_setting PDW_TAG stable TAG

if [ "$DRY_RUN" != "1" ]; then
	command -v docker >/dev/null 2>&1 || die "docker not found"
	[ "${PDW_REQUIRE_SIGNATURES:-1}" != "0" ] && { command -v cosign >/dev/null 2>&1 || die "cosign not found (set PDW_REQUIRE_SIGNATURES=0 only for testing)"; }
fi

# --- Card 1B: single-instance lock + restart-on-exit trap. ---
# flock on $BACKUP_DIR/.update.lock held on fd 9 for the whole run; a second updater dies
# immediately instead of racing pulls/backups/recreates. If flock is unavailable, fall back to an
# atomic mkdir lockdir loop (mkdir is atomic on POSIX filesystems): retry a few times with a
# stale-lock warning, then die — a leftover lockdir from a crashed run is removed by the operator
# after checking no updater is running. The EXIT trap restarts app+runner if we die after stopping
# them (e.g. a backup failure) so the stack is never left stopped by an aborted update.
mkdir -p "$BACKUP_DIR" 2>/dev/null || true
LOCK_FILE="$BACKUP_DIR/.update.lock"
LOCKDIR="$BACKUP_DIR/.update.lockdir"
LOCKDIR_HELD=0
STOPPED=0
cleanup_on_exit() {
	local rc=$?
	trap - EXIT
	if [ "$STOPPED" = "1" ]; then
		STOPPED=0
		log "restarting app and runner after stop (cleanup)..."
		compose start app runner >/dev/null 2>&1 || compose up -d >/dev/null 2>&1 || log "WARNING: cleanup restart of app+runner failed; bring the stack up manually"
	fi
	if [ "$LOCKDIR_HELD" = "1" ]; then rmdir "$LOCKDIR" 2>/dev/null || true; fi
	exit "$rc"
}
trap cleanup_on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ "$DRY_RUN" = "1" ]; then
	log "+ flock -n $LOCK_FILE (single-instance lock; fd held for the run — dry-run does not take it)"
elif command -v flock >/dev/null 2>&1; then
	exec 9>"$LOCK_FILE"
	flock -n 9 || die "another update is already running (lock $LOCK_FILE held); refusing to run concurrently"
else
	attempts=0
	acquired=0
	while [ "$attempts" -lt 5 ]; do
		if mkdir "$LOCKDIR" 2>/dev/null; then acquired=1; break; fi
		attempts=$((attempts + 1))
		log "WARNING: update lock $LOCKDIR already exists (attempt $attempts/5); another updater may be running, or a previous run died without cleanup (stale lock)"
		sleep 1
	done
	[ "$acquired" = "1" ] || die "another update appears to be running (lock $LOCKDIR held; if no updater is running, remove the stale lock directory and retry)"
	LOCKDIR_HELD=1
fi

print_prev_digests() {
	log "previous digests (rollback: docker tag <repo>@<digest> <repo>:previous, then PDW_TAG=previous docker compose up -d):"
	if [ "$DRY_RUN" = "1" ]; then
		for svc in "${SERVICES[@]}"; do log "  ${svc}: dry-run"; done
	else
		for svc in "${SERVICES[@]}"; do log "  ${svc}: ${PREV[$svc]:-none (never pulled)}"; done
	fi
}

# Previous digests (for the rollback printout and the automatic :previous re-tag on failure).
# Collected before any pull overwrites the tags.
declare -A PREV=()
if [ "$DRY_RUN" != "1" ]; then
	for svc in "${SERVICES[@]}"; do
		PREV[$svc]="$(digest_of "$svc" "$(image_ref "$svc")")"
		[ -z "${PREV[$svc]}" ] && PREV[$svc]="none (never pulled)"
	done
fi

# Pull and verify EVERY service image by digest BEFORE any use of the app image (Card 1A /
# Report 3 bug 2: the backup tar previously ran the new, unverified app image). The backup below
# may then use the verified app image — no separate unpinned tool image is needed.
# Card J2: NEW[] records each service's just-pulled digest. The verify loop below is that capture
# loop when signatures are required (the digest it verifies is the new digest); when signatures
# are waived its own loop captures NEW[] so a keeping-new peripheral rollback never depends on
# cosign being enabled.
declare -A NEW=()
for svc in "${SERVICES[@]}"; do
	run docker pull "$(image_ref "$svc")"
done
if [ "${PDW_REQUIRE_SIGNATURES:-1}" != "0" ]; then
	for svc in "${SERVICES[@]}"; do
		if [ "$DRY_RUN" = "1" ]; then
			log "+ cosign verify --certificate-oidc-issuer ${COSIGN_OIDC_ISSUER} --certificate-identity-regexp ${COSIGN_IDENTITY_REGEXP} ${PREFIX}/${svc}@sha256:<digest-after-pull>"
		else
			digest="$(digest_of "$svc" "$(image_ref "$svc")")"
			[ -n "$digest" ] || die "no digest recorded for ${svc} after pull"
			NEW[$svc]="$digest"
			log "verifying ${digest}"
			cosign verify --certificate-oidc-issuer "$COSIGN_OIDC_ISSUER" --certificate-identity-regexp "$COSIGN_IDENTITY_REGEXP" "$digest" >/dev/null \
				|| die "signature verification FAILED for ${svc} (${digest}); refusing to update"
		fi
	done
elif [ "$DRY_RUN" != "1" ]; then
	for svc in "${SERVICES[@]}"; do
		NEW[$svc]="$(digest_of "$svc" "$(image_ref "$svc")")"
	done
fi

# Back up both volumes, with app+runner stopped so their volumes are not tarred live (Card 1B /
# Report 3 bug 8). STOPPED is set before the stop attempt and the EXIT trap restarts the services
# if a backup (or anything else after the stop) dies before the recreate below.
TS="$(date +%Y%m%d%H%M%S)"
if [ "$DRY_RUN" = "1" ]; then
	log "+ compose stop app runner"
else
	log "stopping app and runner so volumes are not backed up live..."
	STOPPED=1
	compose stop app runner || die "stopping app+runner failed; refusing to back up live volumes (cleanup trap will try to restart them)"
fi
for vol in app-data workspace; do
	name="${PROJECT}_${vol}"
	if [ "$DRY_RUN" = "1" ]; then
		log "+ docker run --rm --entrypoint tar -v ${name}:/src:ro -v ${BACKUP_DIR}:/backup $(image_ref app) czf /backup/${name}-${TS}.tar.gz -C /src ."
	elif docker volume inspect "$name" >/dev/null 2>&1; then
		log "backing up ${name} -> ${BACKUP_DIR}/${name}-${TS}.tar.gz"
		docker run --rm --entrypoint tar -v "$name:/src:ro" -v "$BACKUP_DIR:/backup" "$(image_ref app)" czf "/backup/${name}-${TS}.tar.gz" -C /src . \
			|| die "backup of ${name} failed; refusing to update (cleanup trap will restart app+runner)"
	else
		log "skipping backup: volume ${name} not present"
	fi
done

# Recreate and wait for every service's health check. From here the recreate/rollback path itself
# (re)starts the stack, so the stop-cleanup trap no longer applies.
STOPPED=0
if [ "$DRY_RUN" = "1" ]; then
	log "+ rollback on health failure: docker tag <prev-digest> ${PREFIX}/<svc>:previous (peripherals without a previous digest keep their new digest); PDW_TAG=previous compose up -d --wait --wait-timeout ${WAIT_S}"
fi
if run compose up -d --wait --wait-timeout "$WAIT_S"; then
	print_prev_digests
	log "done. Backups in ${BACKUP_DIR} (newest ${TS})."
else
	# Card 1B / Report 3 bug 9: no leaving the stack on failed new images. Re-tag recorded digests
	# to <prefix>/<svc>:previous and recreate once with PDW_TAG=previous for compose (the env
	# file's tag would otherwise win interpolation), then exit nonzero either way — the update
	# failed even when the rollback itself succeeds.
	# Card J2: rollback is per-service, not all-or-nothing. Core services (app + runner, plus
	# runner-android when enabled — it is only in SERVICES then) MUST have a true previous digest:
	# if any core service lacks one, no rollback recreate is attempted at all (logged FATAL),
	# because recreating the core on the failed new images would be worse than stopping. A
	# missing peripheral (browser/egress, and portal if ever added to SERVICES) instead keeps
	# its new image: its just-pulled verified digest NEW[svc] is re-tagged to :previous (logged
	# PARTIAL) so the blanket PDW_TAG=previous recreate still resolves for every service. When
	# every service has a true previous digest this is exactly the pre-J2 behaviour.
	log "ERROR: compose up -d --wait failed; rolling back to previous digests..."
	core_missing=""
	for svc in "${SERVICES[@]}"; do
		case "$svc" in
		app | runner | runner-android) ;;
		*) continue ;;
		esac
		case "${PREV[$svc]:-}" in
		"" | "none (never pulled)") core_missing="${core_missing} ${svc}" ;;
		esac
	done
	if [ -n "$core_missing" ]; then
		log "FATAL: cannot roll back core service(s)${core_missing}: no true previous digest recorded; no rollback recreate attempted (the stack may be on the failed new images — recover manually with the previous digests below)"
		print_prev_digests
		die "update failed: health wait failed; core service(s)${core_missing} have no previous digest, so no rollback recreate was attempted"
	fi
	tags_ok=1
	partial=0
	for svc in "${SERVICES[@]}"; do
		prev="${PREV[$svc]:-}"
		case "$prev" in
		"" | "none (never pulled)")
			# Peripheral only — core services missing a previous digest returned above.
			new="${NEW[$svc]:-}"
			if [ -n "$new" ]; then
				partial=1
				log "PARTIAL: ${svc} has no previous digest; keeping new image ${new} (re-tagging it to ${PREFIX}/${svc}:previous so the PDW_TAG=previous recreate resolves)"
				docker tag "$new" "${PREFIX}/${svc}:previous" || tags_ok=0
			else
				log "FATAL: cannot roll back ${svc}: no previous digest recorded and no just-pulled digest captured to keep new"
				tags_ok=0
			fi
			;;
		*)
			log "re-tagging previous ${prev} -> ${PREFIX}/${svc}:previous"
			docker tag "$prev" "${PREFIX}/${svc}:previous" || tags_ok=0
			;;
		esac
	done
	if [ "$tags_ok" = "1" ]; then
		if (export PDW_TAG=previous; compose up -d --wait --wait-timeout "$WAIT_S"); then
			if [ "$partial" = "1" ]; then
				log "PARTIAL rollback succeeded: stack recreated once with PDW_TAG=previous (peripherals without a previous digest kept their new images); the update FAILED and this script exits nonzero"
			else
				log "rollback succeeded: stack recreated once with PDW_TAG=previous; the update FAILED and this script exits nonzero"
			fi
		else
			log "ERROR: rollback recreate also failed; the stack may be on the failed new images — recover manually with the previous digests below"
		fi
	else
		log "ERROR: rollback aborted before the recreate: a :previous re-tag failed or a service had no usable digest; the stack may be on the failed new images — recover manually with the previous digests below"
	fi
	print_prev_digests
	die "update failed: health wait failed; rollback attempted (see log above)"
fi
