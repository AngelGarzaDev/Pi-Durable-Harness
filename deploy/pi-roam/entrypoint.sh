#!/bin/sh
# Pi Roam container entrypoint.
#
# `server` (the default) starts Pi Roam in the foreground — the container's
# main process. Pi Roam 1.11.0 listens on 127.0.0.1 only (this release has no
# --host option), by design here: Caddy shares this container's network
# namespace (see compose.yaml) and proxies to it over loopback. Nothing else
# can reach Pi Roam.
#
# Any other command is exec'd as-is, for one-off maintenance inside the
# container, e.g. `pi-roam status --dir /data/pi`.
set -eu
# Everything this Pi creates starts owner-only; the server and its session
# tools inherit this umask.
umask 077

ROOT="${PI_ROAM_ROOT:-/data}"
PI_DIR="$ROOT/pi"
export HOME="$ROOT/home"
export XDG_RUNTIME_DIR="$ROOT/runtime"

mkdir -p "$PI_DIR/plugins" "$HOME/.config/pi" "$XDG_RUNTIME_DIR"
# Pi Roam refuses to start on a data directory that is not private; make the
# volume's own folders private (they are this Pi's alone).
chmod 0700 "$ROOT" "$PI_DIR" "$PI_DIR/plugins" "$HOME" "$HOME/.config/pi" "$XDG_RUNTIME_DIR" || true

# Pi Roam never writes its own config; seed a commented pi.json on first start
# only, so the volume shows the owner where config lives. Never overwritten.
if [ ! -e "$PI_DIR/pi.json" ]; then
  cat > "$PI_DIR/pi.json" <<'EOF'
{
	// Pi Roam reads this file at each start (JSON with // comments allowed).
	// The listen port for this container is fixed by the entrypoint
	// (PI_ROAM_PORT, default 8799). This release listens on loopback inside
	// its container; Caddy shares that container's network space.
}
EOF
fi

if [ "$#" -eq 0 ] || [ "$1" = "server" ]; then
  [ "$#" -eq 0 ] || shift
  PORT="${PI_ROAM_PORT:-8799}"
  case "$PORT" in
    ''|*[!0-9]*)
      echo "pi-roam-entrypoint: PI_ROAM_PORT '$PORT' is not a port number." >&2; exit 1 ;;
    80|443|8797)
      echo "pi-roam-entrypoint: PI_ROAM_PORT must not be $PORT (80/443 are Caddy's, 8797 is the ladder's in-container port)." >&2; exit 1 ;;
  esac
  if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ]; then
    echo "pi-roam-entrypoint: PI_ROAM_PORT '$PORT' is outside 1-65535." >&2; exit 1
  fi
  exec pi-roam server --dir "$PI_DIR" --port "${PI_ROAM_PORT:-8799}" "$@"
fi

exec "$@"
