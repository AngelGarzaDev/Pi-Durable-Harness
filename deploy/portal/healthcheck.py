# Container healthcheck: the MCP endpoint answers. 401 (no bearer token) means the server is up and auth works.
import sys
import urllib.error
import urllib.request

try:
    urllib.request.urlopen("http://127.0.0.1:8000/mcp", timeout=3)
    sys.exit(0)
except urllib.error.HTTPError as error:
    sys.exit(0 if error.code == 401 else 1)
except Exception:
    sys.exit(1)
