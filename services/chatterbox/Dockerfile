# Original Chatterbox TTS sidecar (TTS-VOICE-CLONE): ResembleAI/chatterbox 500M English model
# behind a minimal OpenAI-compatible HTTP API (see README.md). The model weights are baked
# into the image at build time (HF_HOME below): the runtime container is read-only with no
# egress, so a lazy first-load download could never succeed. CPU inference works but is slow;
# use a GPU
# build for real-time speech (see README.md).
FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HOST=0.0.0.0 \
    PORT=8000 \
    VOICES_DIR=/voices \
    CHATTERBOX_DEVICE=cpu \
    HF_HOME=/opt/hf-cache

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY app.py .

RUN useradd --create-home --uid 10001 appuser \
    && mkdir -p /voices /opt/hf-cache \
    && chown -R appuser:appuser /voices /opt/hf-cache
USER appuser

# Bake the model weights into the image now (into HF_HOME): runtime is read-only/no-egress,
# so the lazy load in app.py get_model() must find the snapshot already present.
RUN python3 -c "from chatterbox.tts import ChatterboxTTS; ChatterboxTTS.from_pretrained(device='cpu')"

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)"

CMD ["python3", "app.py"]
