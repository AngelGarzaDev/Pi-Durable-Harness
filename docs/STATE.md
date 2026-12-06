# STATE

## Current (agent_b, branch agent/b-browser-gui-checks)
- GUI checks DONE 2026-12-06 via agent-browser inside dev runner on TrueNAS (SSH host `truenas`, session gui3, HOME=/tmp/agent-browser-home/gui3, Chrome /opt/chrome/chrome). Dev stack: checkout `/mnt/servicesTank/docker-volumes/pi/Pi-Durable-Web-Dev-Verify`, project `pi-durable-web-dev-verify`, containers `pi-durable-web-dev-verify-{app,runner,portal}`, `0.0.0.0:18787`. Prod `pi-durable-web-{app,runner,portal}-1` untouched throughout.
- Results: SH2 Settings 896x519 maxH 553 overflow auto. FS2 wsdlg sections all present (736x508). FD4 Delete section/hint verified, nothing deleted. Sidebar resize 256->288->256 via ArrowRight/Left, aria + localStorage. Portal re-auth: locked fields disabled, unlocked (token via DEV_TOKEN env, never printed) enabled, note shown, Scan disabled while host empty. G3 partial: dev has zero secrets, so grants box correctly hidden and no GitHub badges — ticked-checkbox state not shown (no delete-secret UI, won't fake a token).
- Test artefacts in dev only: new chat "Chat" in folder `alpha` (created via UI to get the gear button), screenshot /tmp/wsdlg.png in runner. No code changes on this branch.

## Next step
- S2 and G5 PLAN checkboxes were stale (already built/decided) — ticked 2026-12-06, see NOTES. G3 remainder needs a dev `github_repo_token` secret (user decision) or accept unit tests + conditional-UI check. All other unticked PLAN items are user-blocked (5.2, 12.6, S4, SA4, 14.5). Push/PR needs user approval.

## How to run / test
- `npm run typecheck && npm test`: typecheck clean 2026-12-06. Suite: 684 tests, 679 pass, 2 pre-existing runner-browser fails, 3 skipped.
- Health (TrueNAS): prod `http://127.0.0.1:8787/healthz`, dev `http://127.0.0.1:18787/healthz` and `http://192.168.1.10:18787/healthz` (all ok 2026-12-06).

## Known / needs user
- Never plain `docker compose up` in the dev checkout — `compose.yaml name: pi-durable-web` overrides the project. Always `docker compose -p pi-durable-web-dev-verify ...`. Never print/commit secrets.
