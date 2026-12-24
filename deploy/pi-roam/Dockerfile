# Pi Roam — production image.
# Pi Roam 1.11.0 requires Node >= 26.15.1, so the base is pinned to that exact
# Node by version tag and digest (update both together).
FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214

ARG PI_ROAM_VERSION=1.11.0

# System tools Pi Roam reaches for at runtime:
#   git             — the git backend (changes view) and plugin installs from git URLs
#   openssh-client  — the SSH-host feature (ssh / ssh -O check)
#   ripgrep         — shell searches the agents run in sessions
#   ca-certificates — TLS verification for providers and registries
#   libatomic1      — the Node 26 binary links against it
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      ca-certificates git libatomic1 openssh-client ripgrep \
 && rm -rf /var/lib/apt/lists/*

# The pinned Pi Roam release. `pi-roam --version` makes the build fail loudly
# if the binary cannot start, instead of failing on first run.
RUN npm install -g "@earendil-works/pi-roam@${PI_ROAM_VERSION}" \
 && npm cache clean --force \
 && pi-roam --version

ENV PI_ROAM_ROOT=/data \
    HOME=/data/home \
    XDG_RUNTIME_DIR=/data/runtime \
    SHELL=/bin/bash

# Everything Pi Roam persists lives under /data (one volume):
#   pi/                       its --dir directory: pi.json, plugins/, stores, logs/, cache/
#   .pi.secrets-key-*/        the secrets-vault keys. Pi Roam puts these BESIDE its data
#                             directory, so keeping pi/ nested inside the volume is what
#                             keeps the keys in the volume too (never outside it).
#   home/                     $HOME: ~/.config/pi/AGENTS.md etc., and the default folder
#                             a session works in
#   runtime/                  XDG_RUNTIME_DIR (short local-socket links)
# A fresh named volume inherits this ownership, so no host-side mkdir/chown is needed.
#
# Pi Roam 1.11.0 listens on 127.0.0.1 inside the container (no --host option in
# this release). That is why Caddy shares this container's network namespace
# in compose.yaml: loopback stays loopback for the proxy, and no other
# container or host port can reach Pi Roam except Caddy's two listeners.
RUN mkdir -p /data/pi/plugins /data/home/.config/pi /data/runtime \
 && chown -R node:node /data \
 && chmod 0700 /data /data/pi /data/pi/plugins /data/runtime

COPY entrypoint.sh /usr/local/bin/pi-roam-entrypoint
RUN chmod 0755 /usr/local/bin/pi-roam-entrypoint

USER node
ENTRYPOINT ["pi-roam-entrypoint"]
CMD ["server"]
