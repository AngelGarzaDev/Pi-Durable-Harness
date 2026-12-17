#!/usr/bin/env bash
# Checks a compose directory before `docker compose up`. Read-only.
# Usage: scripts/preflight.sh [dir]            (default: the repo root; dir must hold compose.yaml)
#        scripts/preflight.sh --manifest-only [dir]   (checks compose.yaml only, not the secret files)
# The secret list comes from compose.yaml itself, so adding a secret there is enough.
# Exit 0 = safe to start. Exit 1 = at least one FAIL (WARN lines do not fail).
set -uo pipefail

manifest_only=0
if [ "${1:-}" = "--manifest-only" ]; then manifest_only=1; shift; fi
root="${1:-$(cd "$(dirname "$0")/.." && pwd)}"
cd "$root" || { echo "FAIL: no such directory: $root" >&2; exit 1; }
[ -f compose.yaml ] || { echo "FAIL: no compose.yaml in $root" >&2; exit 1; }

failures=0
ok()   { echo "ok:   $*"; }
warn() { echo "warn: $*"; }
fail() { echo "FAIL: $*"; failures=$((failures + 1)); }

# Declared secrets: "name<TAB>file" from the top-level `secrets:` block (file-backed secrets only).
declared="$(awk '
  /^secrets:/ { in_block = 1; next }
  /^[^ #]/    { in_block = 0 }
  in_block && /^  [A-Za-z0-9_.-]+:/ { name = $1; sub(/:$/, "", name); next }
  in_block && /^    file:/ { file = $2; print name "\t" file }
' compose.yaml)"
declared_names="$(printf '%s\n' "$declared" | cut -f1 | sed '/^$/d')"

# Compose-style interpolation for secret file paths (e.g. ${PDW_SECRETS_DIR:-./secrets}/app_token):
# expand ${VAR}, ${VAR:-default}, ${VAR-default} and $VAR. ':-' takes the default when VAR is unset
# or empty; '-' only when unset. The shell environment wins; otherwise the value comes from
# .env (last assignment), mirroring how compose resolves the same declaration. No eval.
# Expansion is bounded (20 passes): a self-referential value (PDW_X=${PDW_X:-...}) stops expanding
# instead of looping forever, leaving the remainder literal so the path check fails honestly.
env_value() {
  local var="$1" v
  if [ -n "${!var+x}" ]; then printf '%s' "${!var}"; return; fi
  v="$(sed -n "s/^${var}=//p" .env 2>/dev/null | tail -1 | tr -d '\r')"
  printf '%s' "$v"
}
env_is_set() {
  local var="$1"
  if [ -n "${!var+x}" ]; then return 0; fi
  grep -q "^${var}=" .env 2>/dev/null
}
expand_compose_path() {
  local p="$1" var def op val passes=0
  while [ "$passes" -lt 20 ]; do
    passes=$((passes + 1))
    if [[ "$p" =~ \$\{([A-Za-z_][A-Za-z0-9_]*)(:-|-)?([^}]*)\} ]]; then
      var="${BASH_REMATCH[1]}"; op="${BASH_REMATCH[2]:-}"; def="${BASH_REMATCH[3]:-}"
      val="$(env_value "$var")"
      if [ "$op" = ":-" ] && [ -z "$val" ]; then val="$def";
      elif [ "$op" = "-" ] && ! env_is_set "$var"; then val="$def"; fi
      p="${p/"${BASH_REMATCH[0]}"/$val}"
    elif [[ "$p" =~ \$([A-Za-z_][A-Za-z0-9_]*) ]]; then
      var="${BASH_REMATCH[1]}"
      val="$(env_value "$var")"
      p="${p/"${BASH_REMATCH[0]}"/$val}"
    else
      break
    fi
  done
  printf '%s' "$p"
}

# Non-comment lines only, so a comment that mentions a path does not count as a reference.
code="$(grep -v '^[[:space:]]*#' compose.yaml)"
referenced="$(printf '%s\n' "$code" | grep -o '/run/secrets/[A-Za-z0-9_.-]*' | sed 's#^/run/secrets/##' | sort -u)"
listed="$(printf '%s\n' "$code" | grep -E '^[[:space:]]+secrets:[[:space:]]*\[' \
  | sed -e 's/^[^[]*\[//' -e 's/\].*$//' -e 's/,/\n/g' | tr -d ' \t' | sed '/^$/d' | sort -u)"

echo "Preflight for $root"

# 1. Manifest: every secret a container reads or lists is declared at the top level.
while IFS= read -r name; do
  [ -z "$name" ] && continue
  if printf '%s\n' "$declared_names" | grep -qx "$name"; then
    :
  else
    fail "secret '$name' is read from /run/secrets/ or listed in a service, but not declared under top-level secrets:"
  fi
done < <(printf '%s\n%s\n' "$referenced" "$listed" | sort -u)
[ "$failures" -eq 0 ] && ok "compose.yaml: every secret used by a service is declared ($(printf '%s\n' "$declared_names" | grep -c .) declared)"
# 1b. A declared secret that no service uses is probably a leftover. Warn only.
while IFS= read -r name; do
  [ -z "$name" ] && continue
  if ! printf '%s\n' "$referenced" "$listed" | grep -qx "$name"; then
    warn "secret '$name' is declared but no service uses it"
  fi
done <<< "$declared_names"

if [ "$manifest_only" -eq 1 ]; then
  [ "$failures" -eq 0 ] && echo "Preflight passed (manifest only)." && exit 0
  echo "Preflight failed: $failures problem(s)." >&2; exit 1
fi

# 2. Runtime user: containers run as HOST_UID from .env (compose default 1000).
host_uid="$(sed -n 's/^HOST_UID=//p' .env 2>/dev/null | tail -1 | tr -d '\r')"
if [ -z "$host_uid" ]; then
  host_uid=1000
  warn "HOST_UID is not set in .env, so containers run as uid 1000. Run scripts/setup-secrets.sh as your user."
fi

# 3. Each declared secret: present, a regular non-empty file, owned by the container uid, not readable by others.
# PREFLIGHT_SELINUX overrides the detected mode (tests use it to stay independent of the host).
selinux="${PREFLIGHT_SELINUX:-$(command -v getenforce >/dev/null 2>&1 && getenforce 2>/dev/null || echo Disabled)}"
while IFS=$'\t' read -r name file; do
  [ -z "$name" ] && continue
  path="$(expand_compose_path "$file" </dev/null)"
  if [ -d "$path" ]; then
    fail "$name: $path is a directory. Docker creates one when the file is missing at container creation. Remove it, create the file, then docker compose up -d --force-recreate."
    continue
  fi
  if [ ! -e "$path" ]; then
    fail "$name: $path does not exist"
    continue
  fi
  if [ ! -f "$path" ]; then
    fail "$name: $path is not a regular file"
    continue
  fi
  if [ -z "$(tr -d ' \t\r\n' < "$path")" ]; then
    fail "$name: $path is empty. Write a value to it (see README: scripts/setup-secrets.sh creates these)."
    continue
  fi
  mode="$(stat -c %a "$path")"
  owner="$(stat -c %u "$path")"
  if [ $(( 0$mode & 077 )) -ne 0 ]; then
    fail "$name: $path has mode $mode. Use chmod 600."
    continue
  fi
  if [ "$owner" != "$host_uid" ]; then
    fail "$name: $path is owned by uid $owner, but containers run as uid $host_uid. chown it, or run setup as that user."
    continue
  fi
  if [ "$selinux" = "Enforcing" ]; then
    label="$(stat -c %C "$path" 2>/dev/null || echo '?')"
    if [ "$label" != "?" ] && ! printf '%s' "$label" | grep -q container_file_t; then
      fail "$name: $path lacks the container_file_t SELinux label. Run: chcon -t $path"
      continue
    fi
  fi
  ok "$name: $path (mode $mode, uid $owner, non-empty)"
done <<< "$declared"

# 4. Exposure: APP_BIND (environment or .env) sets the address the app is published on. Compose defaults to 0.0.0.0.
if grep -q 'APP_BIND' compose.yaml; then
  bind="${APP_BIND:-$(sed -n 's/^APP_BIND=//p' .env 2>/dev/null | tail -1 | tr -d '\r')}"
  bind="${bind:-0.0.0.0}"
  if [ "$bind" = "0.0.0.0" ]; then
    ok "APP_BIND is 0.0.0.0 (default): the app is reachable from your network. Set 127.0.0.1 to keep it local."
  else
    ok "APP_BIND is $bind (local only if 127.0.0.1)"
  fi
fi

if [ "$failures" -eq 0 ]; then
  echo "Preflight passed. Next: docker compose up -d --build"
  exit 0
fi
echo "Preflight failed: $failures problem(s). Fix them, then run this again." >&2
exit 1
