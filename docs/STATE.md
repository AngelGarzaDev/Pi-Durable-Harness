# STATE

## Current (agent_b, branch agent/b-browser-gui-checks)
- Harness browser tool works for public sites only (`open https://example.com` + `snapshot -i` ok); it refuses non-public IPs, so it cannot open the dev stack at 127.0.0.1:18787 / LAN. Sign-in GUI checks (PLAN SH2, FS2, G3, FD4, sidebar resize, portal re-auth) remain NOT done, not ticked.
- Dev stack on TrueNAS is separate from harness: checkout `/mnt/servicesTank/docker-volumes/pi/Pi-Durable-Web-Dev-Verify`, project `pi-durable-web-dev-verify`, containers `pi-durable-web-dev-verify-{app,runner,portal}`, currently `127.0.0.1:18787`. Its files are owned by pi (3013); edits were made via one-off node:24-alpine `--user 3013:3013` (compose.override.yaml + .env changed to 0.0.0.0, .bak backups made). Rebind NOT yet applied to running dev app.
- Incident 2026-12-06: plain `docker compose up -d app` in dev checkout shut down prod portal twice. Root cause verified: `compose.yaml` has `name: pi-durable-web`, so plain compose targets the prod project, not dev. See NOTES 2026-12-06 entries. NEVER run plain compose up in dev checkout; always `-p pi-durable-web-dev-verify`.
- Check-only recheck (no compose/restart by agent): prod `pi-durable-web-{app,runner,portal}-1` Up ~2m healthy, `127.0.0.1:8787/healthz=ok`; dev Up 25-26m healthy, loopback `18787/healthz=ok`, LAN `192.168.1.10:18787` empty; orphan Created containers gone. Prod was not touched by agent in this check.

## Next step
- Await explicit user go-ahead, then apply dev rebind ONLY with `docker compose -p pi-durable-web-dev-verify up -d app` in dev checkout, verify project labels first, then healthz on loopback, LAN, and prod 8787. Do not touch prod containers.
- Then commit/push docs on agent/b-browser-gui-checks (push/PR needs user approval).

## How to run / test
- `npm run typecheck && npm test`: typecheck clean 2026-12-06. Suite: 684 tests, 679 pass, 2 pre-existing runner-browser fails, 3 skipped.
- Health: prod `http://127.0.0.1:8787/healthz`, dev `http://127.0.0.1:18787/healthz` (on TrueNAS host).

## Known / needs user
- GUI sign-in checks need user decision: public/tunnel URL, agent-browser inside dev runner via SSH, or manual. See PLAN.
- Push/PR needs user approval. Never print/commit secrets.
