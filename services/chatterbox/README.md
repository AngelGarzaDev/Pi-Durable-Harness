# Original Chatterbox TTS sidecar

A minimal OpenAI-compatible speech server around ResembleAI/chatterbox — the original
500M-parameter English model (MIT-licensed code and weights), which can clone a voice from a
short reference sample. The app's default chatterbox-turbo model (served by audio.cpp with
GGUF weights) cannot clone: it rejects the voice field. This sidecar is the compatible
endpoint for cloned voices.

## Running it

It is a Compose profile, off by default and internal-only (no published port, tts network:
app <-> sidecar only, so the runner cannot reach this unauthenticated service):

    docker compose --profile chatterbox up -d --build chatterbox

Then in the app's Settings -> Voice server panel:

1. TTS url: http://chatterbox:8000 (service name; http://127.0.0.1:8000 only if you run
   the sidecar outside Compose on this host).
2. TTS model: a non-turbo name, e.g. chatterbox.
3. Upload sample: pick a clean voice sample (wav/mp3/ogg/m4a, up to 10 MB; the first
   ~6-10 s is what cloning uses). The app enrols it here as the named voice 'default' and
   requests it by name on later speech. Removing the sample in the app deregisters it here.

Enrolled samples live in the chatterbox-voices volume (/voices in the container) and
survive container recreation. The model weights are baked into the image at build time
(HF_HOME=/opt/hf-cache in the Dockerfile), because the running container is read-only with
no egress: rebuild the image to update the weights.

## API

- GET /health — {ok, modelLoaded}
- GET /voices — list enrolled voices
- POST /voices — multipart {name, file} enrol a voice (validated with librosa)
- DELETE /voices/{name} — remove a voice (404 if unknown)
- POST /v1/audio/speech — JSON {input, voice?, exaggeration?, cfg_weight?, temperature?}
  -> 24 kHz mono 16-bit WAV

Speech is generated in chunks of at most 280 characters and always returned as one WAV file.
Unknown voices return a JSON 404. Cloned speech always carries the upstream PerTh watermark.

## CPU vs GPU, and build pinning

- The shipped image is CPU-oriented (CHATTERBOX_DEVICE=cpu; override in the Compose
  environment file, e.g. CHATTERBOX_DEVICE=cuda, with a GPU-capable Docker setup). The 500M
  model on CPU is slow (seconds per sentence or worse); cloning quality is the same.
- requirements.txt leaves chatterbox-tts unpinned pending the first real build:
  pin the exact version that builds and passes a smoke enrol+speech test before relying on it.
- Upstream notes: ResembleAI retired its hosted Chatterbox cloud in August 2026 and the
  research repo is unmaintained — this sidecar vendors no model code, it only calls the
  published chatterbox-tts library API (ChatterboxTTS.from_pretrained / generate).
