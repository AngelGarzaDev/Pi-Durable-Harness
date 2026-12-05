# Container healthcheck. Both must pass:
#  - the MCP endpoint answers. 401 (no bearer token) means the server is up and auth works.
#  - the admin API answers GET /status with the admin token. Without this, a dead admin process would look healthy
#    while the app's panel fails.
import os
import sys
import urllib.error
import urllib.request

MCP_URL = os.environ.get("PORTAL_MCP_URL", "http://127.0.0.1:8000/mcp")
ADMIN_URL = os.environ.get("PORTAL_ADMIN_STATUS_URL",
                           f"http://127.0.0.1:{os.environ.get('PORTAL_ADMIN_PORT', '8001')}/status")
ADMIN_TOKEN_FILE = os.environ.get("PORTAL_ADMIN_TOKEN_FILE", "/run/secrets/portal_admin_token")


def status_of(url: str, headers: dict[str, str] | None = None) -> int:
    request = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=3) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def main() -> int:
    if status_of(MCP_URL) not in (200, 401):
        return 1
    try:
        with open(ADMIN_TOKEN_FILE, encoding="utf-8") as handle:
            token = handle.read().strip()
    except OSError:
        return 1
    if not token:
        return 1
    return 0 if status_of(ADMIN_URL, {"Authorization": f"Bearer {token}"}) == 200 else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:  # noqa: BLE001 - any failure means unhealthy
        sys.exit(1)
