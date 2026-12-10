# Two images from one build stage. Neither image contains the API key; the key is mounted only into `app`.
# Runtime uses tsx (TypeScript run-time loader, a runtime dependency) because the source uses ".js" import specifiers.
# Production images install without devDependencies (no typescript, no test tools).
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# Holds the Anthropic credential; runs the harness and the web UI. No shell tools.
FROM deps AS app
# The containers run as the host user's uid/gid (set by scripts/setup-secrets.sh via .env), so the
# secret files, which are owned by that user and mode 600, are readable without loosening permissions.
ARG APP_UID=1000
ARG APP_GID=1000
# AU1 version identity (docs/AUTO-UPDATE.md): compose/CI pass PDW_VERSION/GIT_SHA; defaults label local builds dev/unknown.
ARG PDW_VERSION=dev
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="pi-durable-web-app" \
      org.opencontainers.image.version="${PDW_VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV PDW_VERSION=${PDW_VERSION} GIT_SHA=${GIT_SHA}
# git runs the push from the app (approval-gated; see docs/DESIGN.md). The token is passed per command, never stored.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY tsconfig.json ./
COPY src ./src
COPY public ./public
RUN mkdir -p /data && chown ${APP_UID}:${APP_GID} /data
ENV NODE_ENV=production
USER ${APP_UID}:${APP_GID}
EXPOSE 8787
CMD ["node", "--import", "tsx", "src/server.ts"]

# Runs the agent's tools (read/write/edit/bash) inside /workspace only. Holds no credentials.
FROM deps AS runner
ARG APP_UID=1000
ARG APP_GID=1000
# AU1 version identity (docs/AUTO-UPDATE.md): compose/CI pass PDW_VERSION/GIT_SHA; defaults label local builds dev/unknown.
ARG PDW_VERSION=dev
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="pi-durable-web-runner" \
      org.opencontainers.image.version="${PDW_VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV PDW_VERSION=${PDW_VERSION} GIT_SHA=${GIT_SHA}
# REA (rea-agents) pinned, runner only (see src/rea.ts). Installed globally into /usr/local (NODE_RO in sandbox).
ARG REA_VERSION=7.0.0
COPY tsconfig.json ./
COPY runner ./runner
ENV NODE_ENV=production
# git lets the model clone and commit inside /workspace. Installed as root, before switching to the app user.
# bubblewrap sandboxes bash for confined chats (runner/sandbox.ts) via a user namespace
# (--unshare-user-try). That needs seccomp=unconfined AND apparmor=unconfined in compose.yaml:
# Docker's default AppArmor profile (docker-default) blocks namespace creation for container
# processes, which is why confined bash was refused on TrueNAS. Verified 2026-12-06 with a
# one-off container: cap-free bwrap + apparmor=unconfined + seccomp=unconfined printed sandbox-ok.
# A file capability on bwrap (setcap cap_sys_admin+ep) does NOT work and was reverted: bwrap refuses
# a non-setuid binary with effective caps ("Unexpected capabilities but not setuid"), compose's
# no-new-privileges would block the cap anyway, and exec fails with EPERM when SYS_ADMIN is not
# in the bounding set. See docs/BUG-BASH-SANDBOX.md.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates bubblewrap \
	&& rm -rf /var/lib/apt/lists/*
# The browser (Chrome + agent-browser) moved to the browser stage below: the runner image no longer contains Chrome.
# REA: global install (229 MB, --ignore-scripts: no native steps needed for the JS MCP server). As root, before USER.
RUN npm install -g --ignore-scripts "rea-agents@${REA_VERSION}" && npm cache clean --force && test -f /usr/local/lib/node_modules/rea-agents/scripts/rea.mjs && node /usr/local/lib/node_modules/rea-agents/scripts/rea.mjs --version || true
RUN mkdir -p /workspace && chown ${APP_UID}:${APP_GID} /workspace
USER ${APP_UID}:${APP_GID}
EXPOSE 7000
CMD ["node", "--import", "tsx", "runner/server.ts"]

# The browser: Chrome + agent-browser, nothing else. No workspace volume, no credentials except browser_token.
# The runner forwards one command per call here (browser/server.ts reuses runner/browser.ts guards + runBrowser).
# Chrome runs unsandboxed in THIS container (decision (b) origin), but with no workspace/secrets to reach, so
# confined chats are safe. Per-chat profiles/work dirs live on tmpfs under /tmp.
FROM deps AS browser
ARG APP_UID=1000
ARG APP_GID=1000
# AU1 version identity (docs/AUTO-UPDATE.md): compose/CI pass PDW_VERSION/GIT_SHA; defaults label local builds dev/unknown.
ARG PDW_VERSION=dev
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="pi-durable-web-browser" \
      org.opencontainers.image.version="${PDW_VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV PDW_VERSION=${PDW_VERSION} GIT_SHA=${GIT_SHA}
# Pinned browser for the browser tool (runner/browser.ts). Bump only with a spike re-check (docs/NOTES.md).
ARG AGENT_BROWSER_VERSION=0.43.0
ARG CHROME_VERSION=158.0.8127.107
COPY tsconfig.json ./
COPY runner ./runner
COPY browser ./browser
ENV NODE_ENV=production
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip fonts-liberation \
		libasound2 libnss3 libgbm1 libgtk-3-0 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 \
		libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libpango-1.0-0 libcairo2 libatspi2.0-0 \
	&& rm -rf /var/lib/apt/lists/* \
	&& mkdir -p /opt/agent-browser /opt/chrome \
	&& curl -fsSL "https://registry.npmjs.org/@agent-browser/cli-linux-x64-gnu/-/cli-linux-x64-gnu-${AGENT_BROWSER_VERSION}.tgz" -o /tmp/ab.tgz \
	&& tar -xzf /tmp/ab.tgz -C /tmp && cp /tmp/package/bin/agent-browser /opt/agent-browser/agent-browser \
	&& chmod 755 /opt/agent-browser/agent-browser \
	&& curl -fsSL "https://storage.googleapis.com/chrome-for-testing-public/${CHROME_VERSION}/linux64/chrome-linux64.zip" -o /tmp/chrome.zip \
	&& unzip -q /tmp/chrome.zip -d /tmp/chrome && cp -r /tmp/chrome/chrome-linux64/. /opt/chrome/ \
	&& chmod 755 /opt/chrome/chrome \
	&& rm -rf /tmp/ab.tgz /tmp/package /tmp/chrome.zip /tmp/chrome \
	&& /opt/agent-browser/agent-browser --version && /opt/chrome/chrome --version
USER ${APP_UID}:${APP_GID}
EXPOSE 7000
CMD ["node", "--import", "tsx", "browser/server.ts"]
