# STATE (rewritten 2026-12-02)

## Repo / branch
/var/home/angel/Pi/durable-web. Branch agent/a-portal-mcp (origin; pushes only here; never main; never force).

## Summary
- Portal MCP (option 1) done and merged earlier (PR #12).
- Voice chat via audio.cpp (AUDIO_URL): V1 client (60a4528), V2 WS messages (3210986), V3 browser UI and V4 docs/compose (this commit range). Live STT+TTS round trip verified on the dev app with local models (free).
- Browser playback of Read aloud not verified in a normal browser (headless blocked autoplay). Mic not tested end to end.

## Current task
Done on branch agent/a-gui-config: architecture rule (DESIGN.md) and AUDIO_URL as a GUI setting (Settings → Voice server). Next: PR to main, merge after tests (user m01090).

## How to run
- npm run typecheck && npm test (about 3 min, ~341 tests)
- Dev: docker compose up -d --build; curl -s http://127.0.0.1:8787/healthz -> ok
- Dev test network attach is manual after recreate: docker network connect pi-ssh-test_lab pi-durable-web-app-1 (and -portal-1)
- Voice on dev: .env has AUDIO_URL=http://192.168.1.10:8085 (local, gitignored)

## Known failures / open
- Read aloud playback unverified with sound (see NOTES, Voice V3/V4).
- Known gap in DESIGN.md "Known gaps" (turn-limit notice, steer test) may be stale; check before editing.
- Earlier test chats and files in workspace/app-data untouched; do not delete without approval.
- Prod (192.168.1.10) not touched by this work.

## Needs you
- Create secrets/portal_token on TrueNAS (deploy failed: bind source missing), then docker compose up -d --build.
- Name a second real SSH host for a live check (needs your OK).
- Decide whether to restrict portal commands per host (currently full access).
- Confirm the Read aloud playback works in your normal browser.
