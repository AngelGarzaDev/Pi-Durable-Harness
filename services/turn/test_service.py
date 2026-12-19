"""Manual service test for V0-4 (not part of npm test; needs a running service).

Posts the two sample clips in tests/fixtures/ (16 kHz mono PCM16 WAV):
  finished.wav  - a complete utterance            -> done must be true
  cut.wav       - speech cut mid-sentence         -> done must be false
and checks /health plus the empty-audio error path.

Usage:  TURN_TEST_URL=http://127.0.0.1:8000 python3 test_service.py
Exit code 0 = all checks pass.
"""

import json
import os
import sys
import urllib.error
import urllib.request
import wave

BASE = os.environ.get("TURN_TEST_URL", "http://127.0.0.1:8000").rstrip("/")
FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tests", "fixtures")


def read_pcm16_wav(path: str) -> bytes:
    with wave.open(path, "rb") as wf:
        assert wf.getframerate() == 16000, f"{path}: sample rate {wf.getframerate()} != 16000"
        assert wf.getnchannels() == 1, f"{path}: not mono"
        assert wf.getsampwidth() == 2, f"{path}: not 16-bit PCM"
        return wf.readframes(wf.getnframes())


def post_turn(pcm: bytes) -> tuple[int, dict]:
    req = urllib.request.Request(
        BASE + "/v1/turn", data=pcm, method="POST",
        headers={"Content-Type": "application/octet-stream"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return res.status, json.loads(res.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or "{}")


def main() -> int:
    failures = []

    def check(name: str, ok: bool, detail: str = "") -> None:
        print(f"{'PASS' if ok else 'FAIL'} {name} {detail}".rstrip())
        if not ok:
            failures.append(name)

    try:
        with urllib.request.urlopen(BASE + "/health", timeout=5) as res:
            health = json.loads(res.read().decode())
        check("health", res.status == 200 and health.get("status") == "ok", str(health))
    except Exception as e:  # noqa: BLE001 - test script: report and fail
        check("health", False, repr(e))
        return 1

    status, body = post_turn(read_pcm16_wav(os.path.join(FIXTURES, "finished.wav")))
    check("finished clip -> done", status == 200 and body.get("done") is True,
          f"status={status} body={body}")

    status, body = post_turn(read_pcm16_wav(os.path.join(FIXTURES, "cut.wav")))
    check("cut clip -> not done", status == 200 and body.get("done") is False,
          f"status={status} body={body}")

    status, _ = post_turn(b"")
    check("empty audio -> 400", status == 400, f"status={status}")

    print("RESULT:", "FAIL " + ",".join(failures) if failures else "all pass")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
