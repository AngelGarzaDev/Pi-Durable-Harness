# portal-mcp-server (pinned) as a streamable-HTTP MCP server for pi-durable-web.
# It owns the SSH key, the host pins and the host list (volume portal-state, /state/ssh). Remote logins go through
# asyncssh here, not OpenSSH, so the container can run as any uid. Two listeners, both on the tools network:
#   :8000  portal-mcp-server (MCP; the model reaches it only via remote_exec)
#   :8001  admin.py (the app's panel API: keygen, scan, add/remove host, test). Bearer token from a secret.
# No model credentials here.
FROM python:3.12-slim
ARG APP_UID=1000
ARG APP_GID=1000
ARG PORTAL_VERSION=4.0.3
# AU1 version identity (docs/AUTO-UPDATE.md): compose/CI pass PDW_VERSION/GIT_SHA; defaults label local builds dev/unknown.
ARG PDW_VERSION=dev
ARG GIT_SHA=unknown
LABEL org.opencontainers.image.title="pi-durable-web-portal" \
      org.opencontainers.image.version="${PDW_VERSION}" \
      org.opencontainers.image.revision="${GIT_SHA}"
ENV PDW_VERSION=${PDW_VERSION} GIT_SHA=${GIT_SHA}
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN pip install "portal-mcp-server==${PORTAL_VERSION}" \
 && groupadd -g ${APP_GID} portal && useradd -u ${APP_UID} -g ${APP_GID} -d /state -M -s /usr/sbin/nologin portal \
 && mkdir -p /state && chown ${APP_UID}:${APP_GID} /state
ENV HOME=/state \
    XDG_CONFIG_HOME=/state/config \
    XDG_STATE_HOME=/state \
    PORTAL_STATE_DIR=/state/ssh \
    PORTAL_HOSTS_YAML=/state/ssh/hosts.yaml \
    PORTAL_SSH_CONFIG=none \
    PORTAL_LOG_DIR=/state/logs
COPY healthcheck.py /usr/local/bin/portal-healthcheck.py
COPY serve.py /usr/local/bin/portal-serve.py
COPY admin.py /usr/local/bin/portal-admin.py
COPY start.sh /usr/local/bin/portal-start.sh
USER ${APP_UID}:${APP_GID}
EXPOSE 8000
# start.sh: import once, start the admin API, then exec portal-mcp-server. Tokens come from secret files.
CMD ["/usr/local/bin/portal-start.sh"]
