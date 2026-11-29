# portal-mcp-server (pinned) as a streamable-HTTP MCP server for pi-durable-web.
# It holds the SSH key (mounted read-only from the portal-ssh volume) and reaches SSH hosts.
# The app container is its only client (internal network, bearer token). No model credentials here.
FROM python:3.12-slim
ARG APP_UID=1000
ARG APP_GID=1000
ARG PORTAL_VERSION=4.0.3
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN pip install "portal-mcp-server==${PORTAL_VERSION}" \
 && groupadd -g ${APP_GID} portal && useradd -u ${APP_UID} -g ${APP_GID} -d /state -M -s /usr/sbin/nologin portal \
 && mkdir -p /state && chown ${APP_UID}:${APP_GID} /state
ENV HOME=/state \
    XDG_CONFIG_HOME=/state/config \
    XDG_STATE_HOME=/state \
    PORTAL_HOSTS_YAML=/ssh/hosts.yaml \
    PORTAL_SSH_CONFIG=none \
    PORTAL_LOG_DIR=/state/logs
COPY healthcheck.py /usr/local/bin/portal-healthcheck.py
COPY serve.py /usr/local/bin/portal-serve.py
USER ${APP_UID}:${APP_GID}
EXPOSE 8000
# The bearer token is read from a secret file, never from the image or the environment of `docker inspect`.
# Default ssh known_hosts is $HOME/.ssh/known_hosts. Point it at the app-written file so only pinned host keys are trusted.
CMD ["sh", "-c", "mkdir -p /state/.ssh && ln -sfn /ssh/known_hosts /state/.ssh/known_hosts && PORTAL_AUTH_TOKEN=$(cat /run/secrets/portal_token) exec python3 /usr/local/bin/portal-serve.py --transport streamable_http --host 0.0.0.0 --port 8000"]
