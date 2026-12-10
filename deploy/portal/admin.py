#!/usr/bin/env python3
"""Portal admin API. The portal container owns the SSH key, the host pins and the host list.

The app (UI, re-auth window, fingerprint confirmation, audit log) calls this API over the internal `tools`
network. The model never sees it: the model reaches the portal only through the MCP endpoint (remote_exec).

Why asyncssh and not the OpenSSH binary: asyncssh does not look up the running uid in /etc/passwd, so the
container can run as any uid (the TrueNAS failure "No user exists for uid 3013" came from OpenSSH).

Files in PORTAL_STATE_DIR (default /state/ssh, volume portal-state):
  id_ed25519 (0600, never leaves this container), id_ed25519.pub, known_hosts (pinned keys only),
  hosts.json (source of truth for the host list), hosts.yaml (what portal-mcp-server reads at start).

Endpoints (bearer token from PORTAL_ADMIN_TOKEN_FILE; never returned to the app's browser):
  GET /status, POST /keygen {replace}, POST /scan {host,port}, POST /hosts {scanId,name,user,confirmFingerprint},
  DELETE /hosts/<name>, POST /test/<name>.

Migration: on start, if the key is missing and PORTAL_LEGACY_SSH_DIR (the old portal-ssh volume, read-only)
has one, the key, known_hosts and host list are imported once (see import_legacy).
"""

import asyncio
import hmac
import json
import os
import re
import secrets
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import asyncssh
import yaml
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

STATE_DIR = os.environ.get("PORTAL_STATE_DIR", "/state/ssh")
LEGACY_DIR = os.environ.get("PORTAL_LEGACY_SSH_DIR", "/legacy")
ADMIN_TOKEN_FILE = os.environ.get("PORTAL_ADMIN_TOKEN_FILE", "/run/secrets/portal_admin_token")
MCP_TOKEN_FILE = os.environ.get("PORTAL_MCP_TOKEN_FILE", "/run/secrets/portal_token")
MCP_URL = os.environ.get("PORTAL_MCP_URL", "http://127.0.0.1:8000/mcp")
PORT = int(os.environ.get("PORTAL_ADMIN_PORT", "8001"))
SCAN_TTL_SECONDS = 600
MAX_BODY = 16 * 1024

PRIVATE_KEY = "id_ed25519"
PUBLIC_KEY = "id_ed25519.pub"
KNOWN_HOSTS = "known_hosts"
HOSTS_JSON = "hosts.json"
HOSTS_YAML = "hosts.yaml"

# Same rules as src/portal-keys.ts (validateHost). Kept in sync by hand; tests/portal-keys.test.ts covers the TS side.
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,62}$")
USER_RE = re.compile(r"^[a-z_][a-z0-9_-]{0,31}$", re.IGNORECASE)
HOST_RE = re.compile(
    r"^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$"
    r"|^\d{1,3}(\.\d{1,3}){3}$|^[0-9a-f:]+$",
    re.IGNORECASE,
)


class AdminError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


# ── small file helpers ──────────────────────────────────────────────────

def write_private(path: str, data: bytes, mode: int = 0o600) -> None:
    """Atomic write: temp file in the same directory, fsync, rename. Mode is set before the data is written."""
    tmp = f"{path}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        os.write(fd, data)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def read_text(path: str) -> str | None:
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        return None


def validate_host(raw: dict[str, Any]) -> dict[str, Any]:
    name = str(raw.get("name", "")).strip()
    host = str(raw.get("host", "")).strip()
    user = str(raw.get("user", "")).strip()
    port_raw = raw.get("port", 22)
    if not NAME_RE.match(name):
        raise AdminError(400, "host name: 1-63 chars, lowercase letters, digits, - or _")
    if not HOST_RE.match(host):
        raise AdminError(400, "host: use a hostname or IP address")
    if not USER_RE.match(user):
        raise AdminError(400, "user: a valid Unix login name")
    try:
        port = int(port_raw)
    except (TypeError, ValueError):
        raise AdminError(400, "port: 1-65535")
    if port < 1 or port > 65535:
        raise AdminError(400, "port: 1-65535")
    return {"name": name, "host": host, "port": port, "user": user}


# ── state ───────────────────────────────────────────────────────────────

class PortalState:
    """Owns the key, the pins and the host list. One lock serialises every change."""

    def __init__(self, state_dir: str):
        self.dir = state_dir
        self.lock = threading.RLock()
        self.scans: dict[str, dict[str, Any]] = {}
        os.makedirs(self.dir, mode=0o700, exist_ok=True)

    def path(self, name: str) -> str:
        return os.path.join(self.dir, name)

    def key_path(self) -> str:
        return self.path(PRIVATE_KEY)

    def load_hosts(self) -> list[dict[str, Any]]:
        text = read_text(self.path(HOSTS_JSON))
        if not text:
            return []
        return list(json.loads(text).get("hosts", []))

    def save_hosts(self, hosts: list[dict[str, Any]]) -> None:
        """Writes hosts.json, known_hosts and hosts.yaml. Order: known_hosts first, so a pin never points at a missing host."""
        known = "".join(
            line + "\n"
            for h in hosts
            for line in (h.get("knownHostsLines") or [h["knownHostsLine"]])
        )
        write_private(self.path(KNOWN_HOSTS), known.encode(), 0o644)
        lines = [
            "# Generated by the portal admin API. Do not edit by hand; use the Portal panel.",
            "hosts:" if hosts else "hosts: {}",
        ]
        for h in hosts:
            lines += [
                f"  {json.dumps(h['name'])}:",
                f"    host: {json.dumps(h['host'])}",
                f"    port: {h['port']}",
                f"    user: {json.dumps(h['user'])}",
                f"    key: {json.dumps(self.key_path())}",
                f"    known_hosts: {json.dumps(self.path(KNOWN_HOSTS))}",
                "    strict_host_key_checking: true",
            ]
        write_private(self.path(HOSTS_YAML), ("\n".join(lines) + "\n").encode(), 0o644)
        write_private(self.path(HOSTS_JSON), json.dumps({"hosts": hosts}, indent=2).encode(), 0o600)

    def status(self) -> dict[str, Any]:
        pub = read_text(self.path(PUBLIC_KEY))
        fingerprint = ""
        if pub:
            fingerprint = asyncssh.import_public_key(pub).get_fingerprint()
        return {
            "keyPresent": pub is not None and os.path.exists(self.key_path()),
            "fingerprint": fingerprint,
            "publicKey": (pub or "").strip(),
            "hosts": [{k: h[k] for k in ("name", "host", "port", "user", "fingerprint")} for h in self.load_hosts()],
        }

    def keygen(self, replace: bool) -> dict[str, Any]:
        with self.lock:
            if os.path.exists(self.key_path()) and not replace:
                raise AdminError(409, "A key already exists. Replace it only if you will re-add every host.")
            key = asyncssh.generate_private_key("ssh-ed25519", comment="pi-durable-web portal")
            write_private(self.key_path(), key.export_private_key("openssh"))
            write_private(self.path(PUBLIC_KEY), key.export_public_key("openssh") + b"\n", 0o644)
            return self.status()


# ── MCP side: keep the live portal-mcp-server in step with hosts.json ─────

async def mcp_call(tool: str, args: dict[str, Any]) -> str:
    token = (read_text(MCP_TOKEN_FILE) or "").strip()
    async with streamablehttp_client(MCP_URL, headers={"authorization": f"Bearer {token}"}) as (r, w, _):
        async with ClientSession(r, w) as session:
            await session.initialize()
            result = await session.call_tool(tool, args)
            text = "".join(getattr(c, "text", "") for c in result.content)
            if result.isError:
                raise RuntimeError(text or "portal tool error")
            return text


def run_mcp(tool: str, args: dict[str, Any]) -> str | None:
    """Returns None on success or a warning string. The file state is already saved, so a failure is not fatal."""
    try:
        asyncio.run(asyncio.wait_for(mcp_call(tool, args), 20))
        return None
    except Exception as error:  # noqa: BLE001 - reported to the app as a warning
        return str(error) or type(error).__name__


# ── operations ──────────────────────────────────────────────────────────

def _text(value) -> str:
    # asyncssh returns algorithm names as bytes; JSON needs str.
    return value.decode() if isinstance(value, bytes) else str(value)


async def _scan_key(host: str, port: int, algorithm: str | None = None) -> asyncssh.SSHKey:
    if algorithm is None:
        key = await asyncio.wait_for(asyncssh.get_server_host_key(host, port), 15)
    else:
        key = await asyncio.wait_for(asyncssh.get_server_host_key(host, port, algorithm=algorithm), 15)
    return key


# Host-key algorithms probed during a scan, most preferred first. A connection may negotiate a
# different algorithm than the scan probe did, so every offered key is pinned (2026-12-10:
# an RSA-only pin made asyncssh reject htpc with "Host key is not trusted" on the agent path).
_SCAN_ALGORITHMS = ("ssh-ed25519", "ecdsa-sha2-nistp256", "ssh-rsa")


async def _scan_keys(host: str, port: int) -> list[asyncssh.SSHKey]:
    keys: list[asyncssh.SSHKey] = []
    seen: set[str] = set()
    for algorithm in _SCAN_ALGORITHMS:
        try:
            key = await _scan_key(host, port, algorithm)
        except TypeError:
            # asyncssh build without the algorithm parameter: one default probe.
            key = await _scan_key(host, port)
            if key is not None and key.get_fingerprint() not in seen:
                keys.append(key)
            break
        except (OSError, asyncssh.Error, asyncio.TimeoutError):
            continue
        if key is not None and key.get_fingerprint() not in seen:
            seen.add(key.get_fingerprint())
            keys.append(key)
    return keys


def scan(state: PortalState, body: dict[str, Any]) -> dict[str, Any]:
    host = str(body.get("host", "")).strip()
    try:
        port = int(body.get("port", 22))
    except (TypeError, ValueError):
        raise AdminError(400, "port: 1-65535")
    if not HOST_RE.match(host) or not 1 <= port <= 65535:
        raise AdminError(400, "host: use a hostname or IP address")
    try:
        keys = asyncio.run(asyncio.wait_for(_scan_keys(host, port), 15))
    except AdminError:
        raise
    except (OSError, asyncssh.Error, asyncio.TimeoutError) as error:
        raise AdminError(502, f"Could not reach {host}:{port}: {error or type(error).__name__}")
    if not keys:
        raise AdminError(502, f"No host key returned by {host}:{port}.")
    key = keys[0]
    now = time.time()
    with state.lock:
        state.scans = {k: v for k, v in state.scans.items() if v["expires"] > now}
        scan_id = secrets.token_urlsafe(16)
        result = {
            "scanId": scan_id,
            "host": host,
            "port": port,
            "keyType": _text(key.algorithm),
            "fingerprint": key.get_fingerprint(),
        }
        state.scans[scan_id] = {**result, "keyLine": key.export_public_key("openssh").decode().strip(), "keyLines": [k.export_public_key("openssh").decode().strip() for k in keys], "expires": now + SCAN_TTL_SECONDS}
    return result


def add_host(state: PortalState, body: dict[str, Any]) -> dict[str, Any]:
    with state.lock:
        scan_id = str(body.get("scanId", ""))
        pending = state.scans.pop(scan_id, None)
        if pending is None or pending["expires"] < time.time():
            raise AdminError(400, "The scan expired or was already used. Scan the host again.")
        if str(body.get("confirmFingerprint", "")) != pending["fingerprint"]:
            raise AdminError(400, "The fingerprint does not match the scanned key. Nothing was saved.")
        fields = validate_host({**body, "host": pending["host"], "port": pending["port"]})
        hosts = state.load_hosts()
        if any(h["name"] == fields["name"] for h in hosts):
            raise AdminError(409, f'A host named "{fields["name"]}" already exists.')
        field = fields["host"] if fields["port"] == 22 else f"[{fields['host']}]:{fields['port']}"
        entry = {
            **fields,
            "fingerprint": pending["fingerprint"],
            "knownHostsLine": f"{field} {pending['keyLine']}",
            "knownHostsLines": [f"{field} {line}" for line in (pending.get("keyLines") or [pending["keyLine"]])],
        }
        hosts.append(entry)
        state.save_hosts(hosts)
    warning = run_mcp("hosts", {"action": "register", "name": entry["name"], "host": entry["host"], "user": entry["user"],
                                "port": entry["port"], "key_path": state.key_path()})
    return {"name": entry["name"], "user": entry["user"], "host": entry["host"], "port": entry["port"],
            "fingerprint": entry["fingerprint"], "warning": warning}


def remove_host(state: PortalState, name: str) -> dict[str, Any]:
    with state.lock:
        hosts = state.load_hosts()
        remaining = [h for h in hosts if h["name"] != name]
        if len(remaining) == len(hosts):
            raise AdminError(404, f'No host named "{name}".')
        state.save_hosts(remaining)
    warning = run_mcp("hosts", {"action": "remove", "name": name})
    return {"removed": name, "warning": warning}


async def _test_login(host: dict[str, Any], state: PortalState) -> str:
    async with await asyncssh.connect(
        host["host"], port=host["port"], username=host["user"],
        client_keys=[state.key_path()], known_hosts=state.path(KNOWN_HOSTS),
        config=[], connect_timeout=8,
    ) as conn:
        result = await asyncio.wait_for(conn.run("echo pi-durable-web-ok", check=False), 10)
        return (result.stdout or "") + (result.stderr or "")


def test_host(state: PortalState, name: str) -> str:
    hosts = [h for h in state.load_hosts() if h["name"] == name]
    if not hosts:
        raise AdminError(404, f'No host named "{name}".')
    try:
        return asyncio.run(_test_login(hosts[0], state)).strip()
    except (OSError, asyncssh.Error, asyncio.TimeoutError) as error:
        raise AdminError(502, f"Login to {name} failed: {error or type(error).__name__}")


def import_legacy(state: PortalState, legacy_dir: str) -> bool:
    """One-time import from the old portal-ssh volume (key, pins, host list). Returns True when something was imported."""
    legacy_key = os.path.join(legacy_dir, PRIVATE_KEY)
    if os.path.exists(state.key_path()) or not os.path.exists(legacy_key):
        return False
    with open(legacy_key, "rb") as f:
        write_private(state.key_path(), f.read())
    pub = read_text(os.path.join(legacy_dir, PUBLIC_KEY))
    if pub:
        write_private(state.path(PUBLIC_KEY), pub.encode(), 0o644)
    known_text = read_text(os.path.join(legacy_dir, KNOWN_HOSTS)) or ""
    known_lines = [ln for ln in known_text.splitlines() if ln.strip() and not ln.startswith("#")]
    yaml_text = read_text(os.path.join(legacy_dir, HOSTS_YAML)) or "hosts: {}"
    declared = (yaml.safe_load(yaml_text) or {}).get("hosts") or {}
    hosts: list[dict[str, Any]] = []
    for name, cfg in declared.items():
        host, port = str(cfg.get("host", "")), int(cfg.get("port", 22))
        field = host if port == 22 else f"[{host}]:{port}"
        pin = next((ln for ln in known_lines if ln.split(" ")[0] == field), None)
        if pin is None:
            continue
        fp = asyncssh.import_public_key(" ".join(pin.split(" ")[1:])).get_fingerprint()
        hosts.append({"name": name, "host": host, "port": port, "user": str(cfg.get("user", "")),
                      "fingerprint": fp, "knownHostsLine": pin})
    state.save_hosts(hosts)
    return True


# ── HTTP ────────────────────────────────────────────────────────────────

def make_handler(state: PortalState, admin_token: str):
    class Handler(BaseHTTPRequestHandler):
        server_version = "portal-admin"

        def log_message(self, fmt: str, *args: Any) -> None:  # no request logging: bodies could hold host data
            return

        def _send(self, status: int, payload: dict[str, Any]) -> None:
            data = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _authorised(self) -> bool:
            header = self.headers.get("authorization", "")
            given = header[7:] if header.startswith("Bearer ") else ""
            return hmac.compare_digest(given.encode(), admin_token.encode())

        def _body(self) -> dict[str, Any]:
            length = int(self.headers.get("content-length", "0") or 0)
            if length > MAX_BODY:
                raise AdminError(413, "request too large")
            raw = self.rfile.read(length) if length else b"{}"
            try:
                data = json.loads(raw or b"{}")
            except json.JSONDecodeError:
                raise AdminError(400, "invalid JSON")
            if not isinstance(data, dict):
                raise AdminError(400, "expected a JSON object")
            return data

        def _route(self, method: str) -> None:
            if not self._authorised():
                return self._send(401, {"error": "unauthorised"})
            path = self.path.split("?", 1)[0]
            try:
                if method == "GET" and path == "/status":
                    return self._send(200, state.status())
                if method == "POST" and path == "/keygen":
                    return self._send(200, state.keygen(bool(self._body().get("replace"))))
                if method == "POST" and path == "/scan":
                    return self._send(200, scan(state, self._body()))
                if method == "POST" and path == "/hosts":
                    return self._send(200, add_host(state, self._body()))
                if method == "DELETE" and path.startswith("/hosts/"):
                    return self._send(200, remove_host(state, path[len("/hosts/"):]))
                if method == "POST" and path.startswith("/test/"):
                    return self._send(200, {"output": test_host(state, path[len("/test/"):])})
                return self._send(404, {"error": "not found"})
            except AdminError as error:
                return self._send(error.status, {"error": error.message})
            except Exception as error:  # noqa: BLE001 - never leak a traceback to the app
                print(f"admin error: {type(error).__name__}", file=sys.stderr)
                return self._send(500, {"error": "internal error in the portal"})

        def do_GET(self) -> None:
            self._route("GET")

        def do_POST(self) -> None:
            self._route("POST")

        def do_DELETE(self) -> None:
            self._route("DELETE")

    return Handler


def main() -> None:
    state = PortalState(STATE_DIR)
    if import_legacy(state, LEGACY_DIR):
        print("imported legacy portal key and hosts", file=sys.stderr)
    if "--import-only" in sys.argv:
        return
    token = (read_text(ADMIN_TOKEN_FILE) or "").strip()
    if not token:
        sys.exit(f"admin token missing: {ADMIN_TOKEN_FILE}")
    server = ThreadingHTTPServer(("0.0.0.0", PORT), make_handler(state, token))
    print(f"portal admin listening on {PORT}", file=sys.stderr)
    server.serve_forever()


if __name__ == "__main__":
    main()
