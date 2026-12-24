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
COPY shared ./shared
COPY public ./public
RUN mkdir -p /data /run/egress-allow && chown ${APP_UID}:${APP_GID} /data /run/egress-allow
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
ARG ANDROID_PLATFORM=android-35
COPY tsconfig.json ./
COPY runner ./runner
COPY shared ./shared
ENV NODE_ENV=production
# git lets the model clone and commit inside /workspace. Installed as root, before switching to the app user.
# bubblewrap sandboxes bash for confined chats (runner/sandbox.ts) via a user namespace
# (--unshare-user-try). That needs the shipped seccomp profile (deploy/seccomp-runner.json) AND apparmor=unconfined in compose.yaml:
# Docker's default AppArmor profile (docker-default) blocks namespace creation for container
# processes, which is why confined bash was refused on TrueNAS. Verified 2026-12-06 with a
# one-off container: cap-free bwrap + apparmor=unconfined + seccomp=unconfined printed sandbox-ok.
# A file capability on bwrap (setcap cap_sys_admin+ep) does NOT work and was reverted: bwrap refuses
# a non-setuid binary with effective caps ("Unexpected capabilities but not setuid"), compose's
# no-new-privileges would block the cap anyway, and exec fails with EPERM when SYS_ADMIN is not
# in the bounding set. See docs/BUG-BASH-SANDBOX.md.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates bubblewrap curl \
	&& rm -rf /var/lib/apt/lists/*
# The browser (Chrome + agent-browser) moved to the browser stage below: the runner image no longer contains Chrome.

RUN mkdir -p /workspace && chown ${APP_UID}:${APP_GID} /workspace
USER ${APP_UID}:${APP_GID}
EXPOSE 7000
CMD ["node", "--import", "tsx", "runner/server.ts"]

# Android/REA variant of the runner (Phase 5): JDK + Android SDK + REA + adb-mcp, behind the compose
# `android` profile. The default runner image above stays small (git, bubblewrap, curl, Node).
FROM runner AS runner-android
ARG APP_UID=1000
ARG APP_GID=1000
ARG PDW_VERSION=dev
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="pi-durable-web-runner-android" \
      org.opencontainers.image.version="${PDW_VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV PDW_VERSION=${PDW_VERSION} GIT_SHA=${GIT_SHA}
# REA (rea-agents) pinned, runner only (see src/rea.ts). Installed globally into /usr/local (NODE_RO in sandbox).
ARG REA_VERSION=7.0.0
# Android (iksnerd/adb-mcp) pinned, runner only (see src/android.ts). Binary + Android SDK under /usr (SYSTEM_RO in the
# bwrap sandbox, so no sandbox code change is needed); the binary sits in /usr/local/bin (NODE_RO for MCP servers).
ARG ADB_MCP_VERSION=0.25.0
ARG ADB_MCP_SHA256_AMD64=3103faa0fc5841d726d5590a4c006a38c29767aa83346e27b7160048cb5b2e34
ARG ADB_MCP_SHA256_ARM64=22d9e061f558bec9940bfb6a7953c7dff430b2a4db899404da2deedc05d17ef7
ARG ANDROID_CMDLINE_TOOLS_VERSION=11076708
ARG ANDROID_CMDLINE_TOOLS_SHA256=2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258
ARG ANDROID_BUILD_TOOLS=35.0.0
USER root
RUN apt-get update && apt-get install -y --no-install-recommends unzip openjdk-17-jdk-headless \
	&& rm -rf /var/lib/apt/lists/*
# REA: global install (229 MB, --ignore-scripts: no native steps needed for the JS MCP server). As root, before USER.
# Fail closed: no `|| true` — a failed REA install must fail the build (like the Android step), not ship a runner whose REA tool is broken.
RUN npm install -g --ignore-scripts "rea-agents@${REA_VERSION}" && npm cache clean --force && test -f /usr/local/lib/node_modules/rea-agents/scripts/rea.mjs && node /usr/local/lib/node_modules/rea-agents/scripts/rea.mjs --version
# Android: adb-mcp binary (pinned + checksum-verified) and the Android SDK (cmdline-tools, platform-tools,
# one build-tools + one platform; no emulator/system-images in v1 — build-only). SDK at /usr/lib/android-sdk so the
# bwrap sandbox sees it read-only via SYSTEM_RO (/usr); adb is symlinked into /usr/bin so `doctor`/Gradle find it.
# Licenses are accepted at build time; projects still need network at build time for Gradle dependency downloads.
RUN set -eu; \
	case "$(uname -m)" in x86_64) ADB_ARCH=amd64; ADB_SHA="${ADB_MCP_SHA256_AMD64}";; aarch64) ADB_ARCH=arm64; ADB_SHA="${ADB_MCP_SHA256_ARM64}";; *) echo "unsupported arch $(uname -m)" >&2; exit 1;; esac; \
	curl -fsSL "https://github.com/iksnerd/adb-mcp/releases/download/v${ADB_MCP_VERSION}/adb-mcp_v${ADB_MCP_VERSION}_linux_${ADB_ARCH}.tar.gz" -o /tmp/adb-mcp.tar.gz; \
	echo "${ADB_SHA}  /tmp/adb-mcp.tar.gz" | sha256sum -c -; \
	tar -xzf /tmp/adb-mcp.tar.gz -C /usr/local/bin adb-mcp; chmod 755 /usr/local/bin/adb-mcp; rm -f /tmp/adb-mcp.tar.gz; \
	/usr/local/bin/adb-mcp -version; \
	curl -fsSL "https://dl.google.com/android/repository/commandlinetools-linux-${ANDROID_CMDLINE_TOOLS_VERSION}_latest.zip" -o /tmp/cmdtools.zip; \
	echo "${ANDROID_CMDLINE_TOOLS_SHA256}  /tmp/cmdtools.zip" | sha256sum -c -; \
	mkdir -p /usr/lib/android-sdk/cmdline-tools/latest; \
	unzip -q /tmp/cmdtools.zip -d /tmp/cmdtools; cp -a /tmp/cmdtools/cmdline-tools/. /usr/lib/android-sdk/cmdline-tools/latest/; rm -rf /tmp/cmdtools /tmp/cmdtools.zip; \
	mkdir -p /usr/lib/android-sdk/licenses; printf '\n8933bad161af4178b1185d1a37fbf41ea5269c55\nd56f5187479451eabf01fb78af6dfcb131a6481e\n24333f8a63b6825ea9c5514f83c2829b004d1fee\n' > /usr/lib/android-sdk/licenses/android-sdk-license; \
	yes | /usr/lib/android-sdk/cmdline-tools/latest/bin/sdkmanager --sdk_root=/usr/lib/android-sdk --licenses >/dev/null || true; \
	/usr/lib/android-sdk/cmdline-tools/latest/bin/sdkmanager --sdk_root=/usr/lib/android-sdk --install "platform-tools" "build-tools;${ANDROID_BUILD_TOOLS}" "platforms;${ANDROID_PLATFORM}" >/dev/null; \
	ln -sf /usr/lib/android-sdk/platform-tools/adb /usr/bin/adb; \
	/usr/lib/android-sdk/cmdline-tools/latest/bin/sdkmanager --sdk_root=/usr/lib/android-sdk --list_installed; \
	java -version; /usr/bin/adb version
USER ${APP_UID}:${APP_GID}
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
COPY shared ./shared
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
	&& /opt/agent-browser/agent-browser --version && /opt/chrome/chrome --version \
	&& apt-get remove -y curl unzip && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
USER ${APP_UID}:${APP_GID}
EXPOSE 7000
CMD ["node", "--import", "tsx", "browser/server.ts"]

# The egress filter (Phase 1): the one network exit for agent traffic. Holds no secrets, no workspace;
# listens on TCP 3128 (CONNECT 80/443 + plain HTTP 80, public addresses or EGRESS_ALLOW_CIDRS only).
FROM deps AS egress
ARG APP_UID=1000
ARG APP_GID=1000
ARG PDW_VERSION=dev
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="pi-durable-web-egress" \
      org.opencontainers.image.version="${PDW_VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV PDW_VERSION=${PDW_VERSION} GIT_SHA=${GIT_SHA}
COPY tsconfig.json ./
COPY runner ./runner
COPY shared ./shared
COPY egress ./egress
# Seed the allow-volume mount point here too (LAN-GUI): whichever container initialises the
# fresh named volume first, the directory arrives owned by the app/egress uid, never root.
RUN mkdir -p /run/egress-allow && chown ${APP_UID}:${APP_GID} /run/egress-allow
ENV NODE_ENV=production
USER ${APP_UID}:${APP_GID}
EXPOSE 3128
CMD ["node", "--import", "tsx", "egress/server.ts"]
