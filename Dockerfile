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
# Pinned browser for the browser tool (runner/browser.ts). Bump only with a spike re-check (docs/NOTES.md).
ARG AGENT_BROWSER_VERSION=0.43.0
ARG CHROME_VERSION=158.0.8127.107
COPY tsconfig.json ./
COPY runner ./runner
ENV NODE_ENV=production
# git lets the model clone and commit inside /workspace. Installed as root, before switching to the app user.
# bubblewrap sandboxes bash for confined chats (runner/sandbox.ts). Needs seccomp=unconfined in compose.yaml.
# cap_add SYS_ADMIN alone does NOT reach bwrap: the runner user is not root, so exec of a plain binary clears the
# permitted set (verified on TrueNAS 2026-12-05: CapBnd had SYS_ADMIN, CapEff was 0, bwrap got Permission denied).
# The file capability below is what makes SYS_ADMIN effective, and only for bwrap (not node, not the whole runner).
# libcap2-bin provides setcap/getcap at build time only.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates bubblewrap libcap2-bin \
	&& setcap 'cap_sys_admin+ep' /usr/bin/bwrap && getcap /usr/bin/bwrap \
	&& rm -rf /var/lib/apt/lists/*
# The browser: the agent-browser native binary (from its npm tarball, JS wrapper not needed) and Chrome for Testing
# with its Debian libraries. Chrome ~413 MB + binary ~20 MB. Both land in /opt (read-only for the runner user);
# per-chat profiles live under /tmp (see runner/browser.ts). Runs unsandboxed in this container (decision (b)).
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip fonts-liberation \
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
RUN mkdir -p /workspace && chown ${APP_UID}:${APP_GID} /workspace
USER ${APP_UID}:${APP_GID}
EXPOSE 7000
CMD ["node", "--import", "tsx", "runner/server.ts"]
