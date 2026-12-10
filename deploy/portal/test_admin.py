"""Tests for the portal admin API (admin.py). Run inside the portal image, which has asyncssh, mcp and pyyaml:

    docker run --rm -v "$PWD/deploy/portal:/t" -w /t pi-durable-web-portal:local python3 -m unittest -v test_admin

No network: SSH scans and logins are replaced with fakes; the MCP call is replaced by a recording stub.
"""

import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

import asyncssh
import yaml

import admin

ADMIN_TOKEN = "test-admin-token-0123456789"


def read_bytes(path: str) -> bytes:
    with open(path, "rb") as f:
        return f.read()


def read_text(path: str) -> str:
    with open(path) as f:
        return f.read()


def new_state(root: str) -> admin.PortalState:
    return admin.PortalState(os.path.join(root, "ssh"))


class FakeScanKey:
    """Stands in for asyncssh.SSHKey from get_server_host_key."""

    def __init__(self, key: asyncssh.SSHKey):
        self.algorithm = key.algorithm
        self._key = key

    def get_fingerprint(self) -> str:
        return self._key.get_fingerprint()

    def export_public_key(self, _fmt: str) -> bytes:
        return self._key.export_public_key("openssh")


class AdminTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.host_key = asyncssh.generate_private_key("ssh-ed25519", comment="fake-host")

    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.state = new_state(self.root)
        self.mcp_calls: list[tuple[str, dict]] = []
        self.mcp_error: str | None = None

        def fake_mcp(tool: str, args: dict) -> str:
            self.mcp_calls.append((tool, args))
            if self.mcp_error:
                raise RuntimeError(self.mcp_error)
            return "ok"

        # run_mcp drives an asyncio loop around mcp_call, so the patched replacement must be a coroutine.

        async def fake_async(tool: str, args: dict) -> str:
            return fake_mcp(tool, args)

        self._patches = [mock.patch.object(admin, "mcp_call", side_effect=fake_async)]
        for p in self._patches:
            p.start()

    def tearDown(self) -> None:
        for p in self._patches:
            p.stop()
        self.tmp.cleanup()

    def fake_scan(self, host_key=None):
        key = host_key or self.host_key

        async def _scan(host: str, port: int, algorithm=None):
            # The scan probes each algorithm; this fake host offers only ed25519.
            if algorithm not in (None, "ssh-ed25519"):
                return None
            return FakeScanKey(key)

        return mock.patch.object(admin, "_scan_key", side_effect=_scan)

    # ── validation ──────────────────────────────────────────────────

    def test_validate_host_accepts_normal_input(self):
        got = admin.validate_host({"name": "lab", "host": "192.168.1.10", "user": "piagent", "port": "2222"})
        self.assertEqual(got, {"name": "lab", "host": "192.168.1.10", "port": 2222, "user": "piagent"})

    def test_validate_host_rejects_bad_name_and_user(self):
        for bad in ({"name": "-lab"}, {"name": "Lab"}, {"name": "a" * 64}):
            with self.assertRaises(admin.AdminError) as ctx:
                admin.validate_host({"host": "example.com", "user": "u", **bad})
            self.assertEqual(ctx.exception.status, 400)
        with self.assertRaises(admin.AdminError):
            admin.validate_host({"name": "lab", "host": "example.com", "user": "-root"})

    def test_validate_host_rejects_bad_port(self):
        for port in (0, 70000, "x"):
            with self.assertRaises(admin.AdminError):
                admin.validate_host({"name": "lab", "host": "example.com", "user": "u", "port": port})

    # ── keygen and status ───────────────────────────────────────────

    def test_keygen_creates_ed25519_key_with_private_mode_0600(self):
        status = self.state.keygen(replace=False)
        self.assertTrue(status["keyPresent"])
        self.assertTrue(status["fingerprint"].startswith("SHA256:"))
        self.assertTrue(status["publicKey"].startswith("ssh-ed25519 "))
        mode = os.stat(self.state.key_path()).st_mode & 0o777
        self.assertEqual(mode, 0o600)

    def test_keygen_refuses_to_overwrite_without_replace(self):
        self.state.keygen(replace=False)
        before = read_bytes(self.state.key_path())
        with self.assertRaises(admin.AdminError) as ctx:
            self.state.keygen(replace=False)
        self.assertEqual(ctx.exception.status, 409)
        self.assertEqual(read_bytes(self.state.key_path()), before)

    def test_keygen_replace_changes_key(self):
        first = self.state.keygen(replace=False)["fingerprint"]
        second = self.state.keygen(replace=True)["fingerprint"]
        self.assertNotEqual(first, second)

    # ── scan and add ────────────────────────────────────────────────

    def test_scan_then_add_pins_key_and_registers_with_mcp(self):
        self.state.keygen(replace=False)
        with self.fake_scan():
            scanned = admin.scan(self.state, {"host": "nas.lan", "port": 22})
        self.assertEqual(scanned["keyType"], "ssh-ed25519")
        self.assertEqual(scanned["fingerprint"], self.host_key.get_fingerprint())
        added = admin.add_host(self.state, {"scanId": scanned["scanId"], "name": "nas", "user": "piagent",
                                             "confirmFingerprint": scanned["fingerprint"]})
        self.assertIsNone(added["warning"])
        hosts = self.state.load_hosts()
        self.assertEqual([h["name"] for h in hosts], ["nas"])
        known = read_text(os.path.join(self.state.dir, "known_hosts"))
        self.assertEqual(known.strip(), f"nas.lan {self.host_key.export_public_key('openssh').decode().strip()}")
        self.assertEqual(self.mcp_calls[-1][0], "hosts")
        self.assertEqual(self.mcp_calls[-1][1]["action"], "register")
        self.assertEqual(self.mcp_calls[-1][1]["name"], "nas")

    def test_scan_pins_every_offered_host_key_algorithm(self):
        # Regression (2026-12-10): a scan that pinned only the negotiated RSA key made the
        # agent path fail with "Host key is not trusted" when asyncssh negotiated ed25519.
        self.state.keygen(replace=False)
        rsa_key = asyncssh.generate_private_key("ssh-rsa", comment="fake-host-rsa")
        offered = {
            "ssh-ed25519": FakeScanKey(self.host_key),
            "ssh-rsa": FakeScanKey(rsa_key),
        }

        async def _scan(host: str, port: int, algorithm=None):
            return offered.get(algorithm or "ssh-ed25519")

        with mock.patch.object(admin, "_scan_key", side_effect=_scan):
            scanned = admin.scan(self.state, {"host": "nas.lan", "port": 22})
        self.assertEqual(scanned["fingerprint"], self.host_key.get_fingerprint())
        admin.add_host(self.state, {"scanId": scanned["scanId"], "name": "nas", "user": "piagent",
                                    "confirmFingerprint": scanned["fingerprint"]})
        hosts = self.state.load_hosts()
        self.assertEqual(len(hosts[0]["knownHostsLines"]), 2)
        known = read_text(os.path.join(self.state.dir, "known_hosts"))
        self.assertIn("ssh-ed25519", known)
        self.assertIn("ssh-rsa", known)

    def test_hosts_yaml_is_what_portal_mcp_reads(self):
        self.state.keygen(replace=False)
        with self.fake_scan():
            scanned = admin.scan(self.state, {"host": "10.0.0.5", "port": 2222})
        admin.add_host(self.state, {"scanId": scanned["scanId"], "name": "box", "user": "ops",
                                     "confirmFingerprint": scanned["fingerprint"]})
        doc = yaml.safe_load(read_text(os.path.join(self.state.dir, "hosts.yaml")))
        self.assertEqual(doc["hosts"]["box"]["host"], "10.0.0.5")
        self.assertEqual(doc["hosts"]["box"]["port"], 2222)
        self.assertEqual(doc["hosts"]["box"]["key"], self.state.key_path())
        self.assertTrue(doc["hosts"]["box"]["strict_host_key_checking"])
        known = read_text(os.path.join(self.state.dir, "known_hosts"))
        self.assertTrue(known.startswith("[10.0.0.5]:2222 "))

    def test_add_rejects_fingerprint_mismatch_and_saves_nothing(self):
        self.state.keygen(replace=False)
        with self.fake_scan():
            scanned = admin.scan(self.state, {"host": "nas.lan"})
        with self.assertRaises(admin.AdminError):
            admin.add_host(self.state, {"scanId": scanned["scanId"], "name": "nas", "user": "u",
                                         "confirmFingerprint": "SHA256:wrong"})
        self.assertEqual(self.state.load_hosts(), [])
        self.assertFalse(os.path.exists(os.path.join(self.state.dir, "known_hosts")) and
                         read_text(os.path.join(self.state.dir, "known_hosts")).strip() != "")

    def test_scan_id_is_single_use(self):
        self.state.keygen(replace=False)
        with self.fake_scan():
            scanned = admin.scan(self.state, {"host": "nas.lan"})
        body = {"scanId": scanned["scanId"], "name": "nas", "user": "u", "confirmFingerprint": scanned["fingerprint"]}
        admin.add_host(self.state, body)
        with self.assertRaises(admin.AdminError):
            admin.add_host(self.state, {**body, "name": "nas2"})

    def test_expired_scan_is_rejected(self):
        self.state.keygen(replace=False)
        with self.fake_scan():
            scanned = admin.scan(self.state, {"host": "nas.lan"})
        self.state.scans[scanned["scanId"]]["expires"] = 0
        with self.assertRaises(admin.AdminError):
            admin.add_host(self.state, {"scanId": scanned["scanId"], "name": "nas", "user": "u",
                                         "confirmFingerprint": scanned["fingerprint"]})

    def test_duplicate_name_is_rejected(self):
        self.state.keygen(replace=False)
        with self.fake_scan():
            s1 = admin.scan(self.state, {"host": "a.lan"})
            s2 = admin.scan(self.state, {"host": "b.lan"})
        admin.add_host(self.state, {"scanId": s1["scanId"], "name": "x", "user": "u", "confirmFingerprint": s1["fingerprint"]})
        with self.assertRaises(admin.AdminError) as ctx:
            admin.add_host(self.state, {"scanId": s2["scanId"], "name": "x", "user": "u", "confirmFingerprint": s2["fingerprint"]})
        self.assertEqual(ctx.exception.status, 409)

    def test_mcp_failure_is_a_warning_not_an_error(self):
        self.state.keygen(replace=False)
        self.mcp_error = "portal-mcp down"
        with self.fake_scan():
            scanned = admin.scan(self.state, {"host": "nas.lan"})
        added = admin.add_host(self.state, {"scanId": scanned["scanId"], "name": "nas", "user": "u",
                                             "confirmFingerprint": scanned["fingerprint"]})
        self.assertIn("portal-mcp down", added["warning"])
        self.assertEqual(len(self.state.load_hosts()), 1)

    def test_scan_failure_returns_502(self):
        async def boom(host, port):
            raise OSError("no route")

        with mock.patch.object(admin, "_scan_key", side_effect=boom):
            with self.assertRaises(admin.AdminError) as ctx:
                admin.scan(self.state, {"host": "nas.lan"})
        self.assertEqual(ctx.exception.status, 502)

    # ── remove ──────────────────────────────────────────────────────

    def test_remove_drops_pin_and_unregisters(self):
        self.state.keygen(replace=False)
        with self.fake_scan():
            scanned = admin.scan(self.state, {"host": "nas.lan"})
        admin.add_host(self.state, {"scanId": scanned["scanId"], "name": "nas", "user": "u",
                                     "confirmFingerprint": scanned["fingerprint"]})
        admin.remove_host(self.state, "nas")
        self.assertEqual(self.state.load_hosts(), [])
        self.assertEqual(read_text(os.path.join(self.state.dir, "known_hosts")), "")
        self.assertEqual(self.mcp_calls[-1], ("hosts", {"action": "remove", "name": "nas"}))

    def test_remove_unknown_is_404(self):
        with self.assertRaises(admin.AdminError) as ctx:
            admin.remove_host(self.state, "ghost")
        self.assertEqual(ctx.exception.status, 404)

    # ── legacy import ───────────────────────────────────────────────

    def test_import_legacy_copies_key_and_only_pinned_hosts(self):
        legacy = os.path.join(self.root, "legacy")
        os.makedirs(legacy)
        src = new_state(os.path.join(self.root, "src"))
        key = src.keygen(replace=False)
        with open(os.path.join(legacy, "id_ed25519"), "wb") as f:
            f.write(read_bytes(src.key_path()))
        with open(os.path.join(legacy, "id_ed25519.pub"), "w") as f:
            f.write(key["publicKey"] + "\n")
        pin = self.host_key.export_public_key("openssh").decode().strip()
        with open(os.path.join(legacy, "known_hosts"), "w") as f:
            f.write(f"tn.lan {pin}\n")
        with open(os.path.join(legacy, "hosts.yaml"), "w") as f:
            yaml.safe_dump({"hosts": {"tn": {"host": "tn.lan", "port": 22, "user": "piagent",
                                              "key": "/ssh/id_ed25519"},
                                      "unpinned": {"host": "other.lan", "port": 22, "user": "x"}}}, f)
        self.assertTrue(admin.import_legacy(self.state, legacy))
        self.assertEqual(read_bytes(self.state.key_path()), read_bytes(src.key_path()))
        hosts = self.state.load_hosts()
        self.assertEqual([h["name"] for h in hosts], ["tn"])
        self.assertEqual(hosts[0]["fingerprint"], self.host_key.get_fingerprint())
        # Second run does nothing: the key now exists in the state dir.
        self.assertFalse(admin.import_legacy(self.state, legacy))

    # ── HTTP surface ────────────────────────────────────────────────

    def serve(self):
        handler = admin.make_handler(self.state, ADMIN_TOKEN)
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        return f"http://127.0.0.1:{server.server_address[1]}"

    def call(self, base, method, path, body=None, token=ADMIN_TOKEN):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(base + path, data=data, method=method,
                                     headers={"content-type": "application/json", "authorization": f"Bearer {token}"})
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read() or b"{}")
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read() or b"{}")

    def test_http_requires_bearer_token(self):
        base = self.serve()
        self.assertEqual(self.call(base, "GET", "/status", token="wrong")[0], 401)
        self.assertEqual(self.call(base, "GET", "/status", token="")[0], 401)

    def test_http_status_and_keygen_round_trip(self):
        base = self.serve()
        code, body = self.call(base, "GET", "/status")
        self.assertEqual(code, 200)
        self.assertFalse(body["keyPresent"])
        code, body = self.call(base, "POST", "/keygen", {"replace": False})
        self.assertEqual(code, 200)
        self.assertTrue(body["keyPresent"])
        self.assertEqual(self.call(base, "POST", "/keygen", {"replace": False})[0], 409)

    def test_http_rejects_bad_json_and_unknown_route(self):
        base = self.serve()
        req = urllib.request.Request(base + "/keygen", data=b"[1,2]", method="POST",
                                     headers={"authorization": f"Bearer {ADMIN_TOKEN}"})
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(ctx.exception.code, 400)
        self.assertEqual(self.call(base, "GET", "/nope")[0], 404)

    def test_http_internal_error_hides_detail(self):
        base = self.serve()
        with mock.patch.object(self.state, "status", side_effect=RuntimeError("secret path /state/ssh/x")):
            code, body = self.call(base, "GET", "/status")
        self.assertEqual(code, 500)
        self.assertNotIn("secret", json.dumps(body))

    def test_private_key_never_in_status_or_http_body(self):
        self.state.keygen(replace=False)
        base = self.serve()
        _, body = self.call(base, "GET", "/status")
        self.assertNotIn("PRIVATE KEY", json.dumps(body))
        self.assertNotIn("OPENSSH PRIVATE", json.dumps(body))


if __name__ == "__main__":
    unittest.main()
