# Bug: TrueNAS SSH tool returns "MCP session expired"

- **Reported by:** agent_b, at the user's request
- **Tool:** `ssh-truenas` (`mcp__ssh-truenas__remote_exec`)
- **Symptom:** every call returns `MCP session expired`, including retries and a retry after a 15-second wait.
- **Tried:**
  - Restarting all containers: error persisted.
  - Several new chats: error persisted.
- **Not checked:**
  - Whether plain `ssh` to TrueNAS works from a host terminal.
  - Which process serves the `ssh-truenas` tool (not a container in this workspace).
- **Likely cause:** the tool's server-side session is dead and not renewing. Not a TrueNAS fault unless a direct SSH test also fails.
- **Needed from the user:** output of a direct `ssh <user>@<truenas-ip>` test, and how the `ssh-truenas` server is started.
