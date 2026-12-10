# AVC agent-container wiring — PROPOSAL (do not apply yet)

> Status: **proposal only**. Written for task T2.6 of `docs/AGENT-VCS.md`.
> Do not apply to any agent setup until the user approves it and the open
> environment questions E1/E8 (see `docs/AGENT-VCS.md`) are answered.
> Test agents only — never the production stack (port 8787).

## What this proposes

Run each agent in its own ZFS-clone workspace, created by `avcd` on the
host, and bind-mount that clone into the agent's container at the same
path the agent already uses as its workspace (for example
`/workspace/durable-web-c`). The agent then records changes with the
`avc` CLI / Pi extension exactly as on the host; nothing inside the
container needs to know about ZFS.

## Host side (already implemented, T2.1–T2.5)

- `avcd setup` creates the datasets under `AVC_ZFS_PARENT`
  (`store`, `main`, `ws`, `test`) per `docs/AGENT-VCS.md` T2.2.
- `avcd` serves the unix socket at `AVCD_SOCKET` (mode 0660, bearer
  token in `AVCD_TOKEN`).
- `agent-vcs/scripts/start-agent-workspace.sh <name> <actor>` asks avcd
  to create a workspace and prints its mount path:

  ```sh
  AVCD_SOCKET=/run/avcd/avcd.sock AVCD_TOKEN=… \
    agent-vcs/scripts/start-agent-workspace.sh myws agent_d
  # → /…/ws-mounts/myws   (AVC_WS_MOUNT_ROOT/<name>)
  ```

## Container changes (the proposal — not applied)

For **test agent** containers only, add:

1. **Bind mounts**
   - the workspace clone printed by the script →
     the agent's existing workspace path (same path as on the host is
     strongly preferred: the avc database stores host paths — E8);
   - the avc store (`AVC_STORE` on the host) read-write, so `avc` can
     open the database and blobs inside the container;
   - the directory containing the avcd socket, so the socket file is
     reachable at the same path inside the container.
2. **Environment variables**
   - `AVC_STORE` — store path (same as host path, see above);
   - `AVC_WORKSPACE` — the workspace name from the script call;
   - `AVCD_SOCKET` — avcd socket path;
   - `AVCD_TOKEN` — bearer token, supplied from the host's secret
     store at container start; never committed to any file in git.
3. **Image contents**
   - `avc`: build `agent-vcs` (`npm ci --include=dev && npm run build`,
     Node ≥ 22.5) and put its `avc` bin on `PATH`;
   - the Pi extension from T1.9 (`extension/pi/`), once E1/E5 are
     answered (where agents run, how extensions are installed).

## Acceptance (when approved and applied to test agents)

- Two test agents run in parallel in separate clones.
- `avc log --actor <a>` shows each agent's operations under its own
  workspace only.
- The production stack on port 8787 is untouched: its containers'
  start times are identical before and after.

## Open questions before applying

- E1: where do the agents run (Docker on the TrueNAS host, or
  elsewhere), and how is each agent's workspace mounted today?
- E8: can clones be mounted at the same path as on the host (the
  database stores host paths)? Which uid do agent processes run as,
  and does it have write access to the store and ZFS mounts?
- Socket permissions: avcd's socket is 0660; the container user needs
  to be in the socket's group (or avcd adjusted) — decide with E8.
