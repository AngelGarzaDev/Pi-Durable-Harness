# Starts portal-mcp-server's HTTP transport with an explicit Host allowlist.
# Why: FastMCP enables DNS-rebinding protection and, because the server is built for 127.0.0.1, only allows
# Host 127.0.0.1 / localhost. The app reaches this container as "portal:8000", so every request got
# "Invalid Host header" (401/421-style refusal). The package is pinned, so the allowlist is set here instead.
# Bearer-token auth and the loopback check in the CLI are unchanged.
import sys

from mcp.server.transport_security import TransportSecuritySettings
from portal_mcp_server import cli

cli.mcp.settings.transport_security = TransportSecuritySettings(
    enable_dns_rebinding_protection=True,
    allowed_hosts=["portal:*", "127.0.0.1:*", "localhost:*"],
    allowed_origins=[],
)
sys.exit(cli.main())
