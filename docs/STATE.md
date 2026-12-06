# STATE

## Current (agent_b, branch agent/b-browser-gui-checks)
- Dev rebind DONE 2026-12-06 (user "Go"): dev app recreated with `docker compose -p pi-durable-web-dev-verify up -d --no-deps app` only. Dev app now `0.0.0.0:18787->8787/tcp`, healthy; healthz ok on loopback AND LAN 192.168.1.10:18787. Dev runner/portal untouched. Prod `pi-durable-web-{app,runner,portal}-1` IDs/StartedAt unchanged, healthy, 8787 ok — prod untouched. See NOTES 2026-12-06 entries for root cause (`compose.yaml name: pi-durable-web` overrides project; never plain compose up in dev checkout).
- Harness browser tool is public-sites only; it refused 127.0.0.1 earlier and LAN is also non-public, so sign-in GUI checks (PLAN SH2, FS2, G3, FD4, sidebar resize, portal re-auth) remain NOT done, not ticked. Dev stack is now LAN-reachable for a user browser / other GUI route decision.
- Dev stack: TrueNAS checkout `/mnt/servicesTank/docker-volumes/pi/Pi-Durable-Web-Dev-Verify`, project `pi-durable-web-dev-verify`, containers `pi-durable-web-dev-verify-{app,runner,portal}`, port `0.0.0.0:18787`. Keep running. Prod/harness containers must not be touched by agent.

## Next step
- User decision for GUI checks: open dev UI in own browser at http://192.168.1.10:18787 and sign in (app token in dev secrets, never print), or run agent-browser inside dev runner via SSH, or manual. Until sign-in GUI is actually done, do not tick GUI items.
- Push/PR for this branch needs user approval.

## How to run / test
- `npm run typecheck && npm test`: typecheck clean 2026-12-06. Suite: 684 tests, 679 pass, 2 pre-existing runner-browser fails, 3 skipped.
- Health (TrueNAS): prod `http://127.0.0.1:8787/healthz`, dev `http://127.0.0.1:18787/healthz` and `http://192.168.1.10:18787/healthz`.

## Known / needs user
- Push/PR needs user approval. Never print/commit secrets.
- Dev stack now binds 0.0.0.0 per user instruction; LAN users can reach it. Prod changes etc: see docs/IDEAS.md.
